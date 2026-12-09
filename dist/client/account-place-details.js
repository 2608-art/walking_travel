(() => {
  'use strict';

  const fields = [
    {name:'menu', label:'대표 메뉴·이용 정보', max:160},
    {name:'price', label:'가격·비용', max:120},
    {name:'hours', label:'운영시간·휴무', max:240},
    {name:'description', label:'간단 소개·방문 메모', max:600},
    {name:'rating', label:'내 평점 (0~5점)'},
    {name:'source', label:'참고 링크', max:1024}
  ];

  const panels = new WeakMap();
  let editor;

  async function request(placeId, {method = 'GET', details, signal} = {}) {
    const options = {method, cache:'no-store', signal};
    if (details !== undefined) {
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify(details);
    }
    const response = await fetch('/api/account/place-details/' + encodeURIComponent(placeId), options);
    if (response.status === 401) return null;
    if (!response.headers.get('Content-Type')?.includes('application/json')) {
      throw new Error('내 상세정보에 연결하지 못했어요. 다시 시도해 주세요.');
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '내 상세정보를 불러오지 못했어요.');
    return data.details;
  }

  function display(container, values) {
    const result = container.querySelector('.personal-place-values');
    result.replaceChildren();
    result.hidden = Object.keys(values).length === 0;
    if (result.hidden) return;
    const list = document.createElement('dl');
    for (const field of fields) {
      const value = values[field.name];
      if (value == null || value === '') continue;
      const row = document.createElement('div');
      const name = document.createElement('dt');
      const detail = document.createElement('dd');
      name.textContent = field.label;
      if (field.name === 'source') {
        const link = document.createElement('a');
        link.href = value;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = '내 참고 링크 열기 ↗';
        detail.append(link);
      } else {
        detail.textContent = field.name === 'rating' ? String(value) + ' / 5' : value;
      }
      row.append(name, detail);
      list.append(row);
    }
    result.append(list);
  }

  async function refresh(container) {
    const panel = panels.get(container);
    panel.read?.abort();
    const read = new AbortController();
    panel.read = read;
    display(container, {});
    try {
      const values = await request(panel.place.id, {signal:read.signal});
      if (container.isConnected && !read.signal.aborted && values) display(container, values);
    } catch { /* 상세정보 편집창에서 연결 상태를 안내한다. */ }
  }

  function signedOut(dialog, status, actions) {
    status.textContent = 'Google 계정으로 로그인하면 내 상세정보를 저장할 수 있어요.';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-primary';
    button.textContent = 'Google 로그인';
    button.onclick = () => {
      dialog.close();
      window.HangeoreumLodgings.open();
    };
    actions.replaceChildren(button);
  }

  async function openEditor(container, trigger, place) {
    if (editor?.open) return;
    const controller = new AbortController();
    const dialog = document.createElement('dialog');
    editor = dialog;
    dialog.id = 'personal-place-details-dialog';
    dialog.className = 'modal lodging-dialog personal-place-editor';
    dialog.setAttribute('aria-labelledby','personal-place-title');
    dialog.innerHTML = '<div class="lodging-dialog-head"><h2 id="personal-place-title"></h2>' +
      '<button type="button" class="btn btn-outline" data-close-edit aria-label="내 상세정보 닫기" autofocus>닫기</button></div>' +
      '<p>저장한 내용은 로그인한 내 Google 계정에서만 보여요.</p>' +
      '<form><div class="personal-place-fields"></div><p role="status" class="personal-place-status" aria-live="polite"></p>' +
      '<div class="modal-actions personal-place-actions"></div></form>';
    dialog.querySelector('h2').textContent = place.name + ' 내 상세정보';
    const close = dialog.querySelector('[data-close-edit]');
    const form = dialog.querySelector('form');
    const status = dialog.querySelector('[role=status]');
    const actions = dialog.querySelector('.personal-place-actions');
    close.onclick = () => dialog.close();
    dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
    dialog.addEventListener('close', () => {
      controller.abort();
      dialog.remove();
      if (editor === dialog) editor = null;
      if (!document.querySelector('dialog[open]') && trigger.isConnected) trigger.focus();
    }, {once:true});
    document.body.append(dialog);
    dialog.showModal();
    status.textContent = '내 상세정보를 불러오는 중이에요…';

    let values;
    try {
      values = await request(place.id, {signal:controller.signal});
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
      return;
    }
    if (controller.signal.aborted) return;
    if (values === null) return signedOut(dialog, status, actions);
    status.textContent = '입력한 항목만 저장돼요. 비워서 저장하면 내 입력을 지울 수 있어요.';

    const inputs = {};
    const fieldList = form.querySelector('.personal-place-fields');
    for (const field of fields) {
      const label = document.createElement('label');
      label.textContent = field.label;
      const multiline = ['description','hours'].includes(field.name);
      const input = document.createElement(multiline ? 'textarea' : 'input');
      input.className = 'text-field';
      input.name = field.name;
      if (field.max) input.maxLength = field.max;
      if (multiline) input.rows = 2;
      if (field.name === 'rating') {
        input.type = 'number';
        input.min = '0';
        input.max = '5';
        input.step = '0.1';
      }
      if (field.name === 'source') input.type = 'url';
      input.value = values[field.name] ?? '';
      inputs[field.name] = input;
      label.append(input);
      fieldList.append(label);
    }
    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'btn btn-primary';
    save.textContent = '저장';
    actions.append(save);
    inputs.menu.focus({preventScroll:true});

    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const details = Object.fromEntries(fields.map(field => {
        const value = inputs[field.name].value.trim();
        return [field.name, field.name === 'rating' ? (value === '' ? null : Number(value)) : value];
      }));
      status.textContent = '저장 중이에요…';
      save.disabled = close.disabled = true;
      try {
        const saved = await request(place.id, {method:'PUT', details, signal:controller.signal});
        if (saved === null) {
          form.onsubmit = event => event.preventDefault();
          fieldList.replaceChildren();
          signedOut(dialog, status, actions);
          return;
        }
        if (container.isConnected) {
          panels.get(container)?.read?.abort();
          display(container, saved);
          container.querySelector('.personal-place-feedback').textContent = '내 상세정보를 저장했어요.';
        }
        dialog.close();
      } catch (error) {
        if (!controller.signal.aborted) status.textContent = error.message;
      } finally {
        save.disabled = close.disabled = false;
      }
    };
  }

  function mount(container, place) {
    if (!container) return;
    panels.set(container, {place, read:null});
    container.innerHTML = '<div class="personal-place-heading"><strong>내 상세정보</strong>' +
      '<button type="button" class="btn btn-outline" aria-haspopup="dialog">입력·수정</button></div>' +
      '<div class="personal-place-values" hidden></div><p class="personal-place-feedback" role="status"></p>';
    const button = container.querySelector('button');
    button.onclick = () => openEditor(container, button, place);
    refresh(container);
  }

  window.addEventListener('hangeoreum:account-session-changed', () => {
    for (const container of document.querySelectorAll('[data-personal-place-details]')) {
      if (panels.has(container)) refresh(container);
    }
  });

  window.HangeoreumPlaceDetails = Object.freeze({mount});
})();
