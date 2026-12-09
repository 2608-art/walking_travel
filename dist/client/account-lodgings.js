(() => {
  'use strict';
  const dialog = document.getElementById('lodging-dialog');
  const body = document.getElementById('lodging-dialog-body');
  let active;
  let googleScript;

  const $ = selector => body.querySelector(selector);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const message = text => { $('#lodging-status').textContent = text; };
  const isPoint = item => item && Number.isFinite(item.lat) && Number.isFinite(item.lon) && item.name && item.address;

  async function api(view, path, method = 'GET', payload) {
    const options = {method, cache:'no-store', signal:view.signal};
    if (payload !== undefined) {
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify(payload);
    }
    const response = await fetch(path, options);
    if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('숙소 서비스를 연결하지 못했어요.');
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || '다시 시도해 주세요.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function googleId() {
    if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
    if (!googleScript) googleScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      const fail = () => {
        clearTimeout(timeout);
        script.remove();
        reject(new Error('구글 로그인을 불러오지 못했어요. 다시 시도해 주세요.'));
      };
      const timeout = setTimeout(fail, 12000);
      script.onerror = fail;
      script.onload = () => {
        if (!window.google?.accounts?.id) return fail();
        clearTimeout(timeout);
        resolve(window.google.accounts.id);
      };
      document.head.append(script);
    }).catch(error => { googleScript = null; throw error; });
    return googleScript;
  }

  function replaceView(view, content) {
    view.map?.destroy();
    view.map = null;
    body.innerHTML = content;
  }

  function setupLodgingMap(view) {
    const leaflet = window.L;
    if (!leaflet) return null;
    const panel = $('#lodging-map-panel');
    const canvas = $('#lodging-map');
    const markers = new Map();
    let map, layer;
    const icon = leaflet.divIcon({
      className:'lodging-map-pin', iconSize:[22,22], iconAnchor:[11,11], popupAnchor:[0,-10]
    });

    function removeMap() {
      map?.remove();
      map = null;
      markers.clear();
      panel.hidden = true;
    }

    function fitSaved() {
      if (!map || !markers.size) return;
      map.closePopup();
      const points = [...markers.values()].map(marker => marker.getLatLng());
      if (points.length === 1) map.setView(points[0], 14);
      else map.fitBounds(points, {padding:[28,28], maxZoom:14});
    }

    function update(lodgings) {
      const points = lodgings.filter(isPoint);
      if (!points.length) {
        removeMap();
        return;
      }
      panel.hidden = false;
      if (!map) {
        map = leaflet.map(canvas, {scrollWheelZoom:false});
        leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom:19,
          attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(map);
        layer = leaflet.layerGroup().addTo(map);
      }
      layer.clearLayers();
      markers.clear();
      for (const place of points) {
        const popup = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = place.name;
        const address = document.createElement('div');
        address.textContent = place.address;
        popup.append(name, address);
        const marker = leaflet.marker([place.lat, place.lon], {icon, title:place.name})
          .bindPopup(popup).addTo(layer);
        markers.set(place.id, marker);
      }
      fitSaved();
    }

    function focus(id) {
      const marker = markers.get(id);
      if (!marker || !map) return;
      panel.scrollIntoView({block:'nearest'});
      map.setView(marker.getLatLng(), 15);
      marker.openPopup();
    }

    function destroy() {
      view.signal.removeEventListener('abort', destroy);
      removeMap();
    }

    $('#lodging-map-all').onclick = fitSaved;
    view.signal.addEventListener('abort', destroy, {once:true});
    return {update, focus, destroy};
  }

  async function signedOut(view) {
    replaceView(view, `<p>구글 계정으로 로그인하면 저장한 숙소를 다른 기기에서도 불러올 수 있어요.</p>
      <div id="lodging-sign-in"></div><p id="lodging-status" class="small" role="status">구글 로그인 연결 중…</p>
      <a class="small" href="./privacy.html" target="_blank" rel="noopener">개인정보 처리 안내</a>`);
    const google = await googleId();
    if (view.signal.aborted) return;
    const challenge = await api(view, '/api/account/challenge', 'POST');
    if (view.signal.aborted) return;
    google.initialize({
      client_id: challenge.clientId,
      nonce: challenge.nonce,
      auto_select: false,
      callback: async ({credential}) => {
        if (view.signal.aborted) return;
        message('로그인 중…');
        try {
          const account = await api(view, '/api/account/session', 'POST', {credential});
          window.dispatchEvent(new Event('hangeoreum:account-session-changed'));
          if (!view.signal.aborted) await signedIn(view, account);
        } catch (error) {
          if (!view.signal.aborted) failure(view, error);
        }
      }
    });
    google.renderButton($('#lodging-sign-in'), {theme:'outline', size:'large', text:'signin_with', locale:'ko', width:250});
    message('');
  }

  async function renderLodgings(view) {
    const {lodgings} = await api(view, '/api/account/lodgings');
    if (view.signal.aborted) return;
    window.dispatchEvent(new CustomEvent('hangeoreum:account-lodgings-updated', {detail:lodgings.filter(isPoint)}));
    const list = $('#lodging-list');
    view.map?.update(lodgings);
    list.innerHTML = lodgings.length ? lodgings.map((entry, index) => {
      const label = `<strong>${escape(entry.name)}</strong><small>${escape(entry.address)}</small>`;
      const location = view.map && isPoint(entry)
        ? `<button type="button" class="lodging-map-link" data-lodging-map="${index}" aria-label="${escape(entry.name)} 지도에서 보기, ${escape(entry.address)}">${label}</button>`
        : `<div>${label}</div>`;
      return `
      <li>${location}
      <div class="lodging-row-actions">
        ${view.choose ? `<button type="button" class="btn btn-outline" data-lodging-pick="${index}" aria-label="${escape(entry.name)} 선택">선택</button>` : ''}
        <button type="button" class="btn btn-outline" data-lodging-remove="${index}" aria-label="${escape(entry.name)} 삭제">삭제</button>
      </div></li>`;
    }).join('') : '<li class="small">저장한 숙소가 아직 없어요.</li>';
    list.querySelectorAll('[data-lodging-map]').forEach(button => button.onclick = () => {
      view.map?.focus(lodgings[Number(button.dataset.lodgingMap)].id);
    });
    list.querySelectorAll('[data-lodging-pick]').forEach(button => button.onclick = () => {
      const {name, address, lat, lon} = lodgings[Number(button.dataset.lodgingPick)];
      dialog.close();
      view.choose({id:'custom', name, address, lat, lon});
    });
    list.querySelectorAll('[data-lodging-remove]').forEach(button => button.onclick = async () => {
      const entry = lodgings[Number(button.dataset.lodgingRemove)];
      if (!window.confirm(entry.name + '을(를) 내 숙소에서 삭제할까요?')) return;
      button.disabled = true;
      try {
        await api(view, '/api/account/lodgings/' + encodeURIComponent(entry.id), 'DELETE');
        await renderLodgings(view);
        if (!view.signal.aborted) message('저장한 숙소를 삭제했어요.');
      } catch (error) { if (!view.signal.aborted) report(view, error); }
      finally { button.disabled = false; }
    });
  }

  async function signedIn(view, account) {
    replaceView(view, `<div class="lodging-account"><p id="lodging-account-email" class="small"></p><button class="btn btn-outline" id="lodging-logout" type="button">로그아웃</button></div>
      <section id="lodging-map-panel" class="lodging-map-panel" aria-labelledby="lodging-map-title" hidden>
        <div class="lodging-map-head">
          <h3 id="lodging-map-title">숙소 위치</h3><button class="btn btn-outline" id="lodging-map-all" type="button">전체 보기</button>
        </div>
        <div id="lodging-map" class="lodging-map" role="region" aria-label="저장한 숙소 지도"></div>
      </section>
      <ul id="lodging-list" class="lodging-list" aria-label="저장한 숙소"></ul>
      <form id="lodging-search-form" class="lodging-form">
        <label class="field-label" for="lodging-query">숙소 이름 또는 주소</label>
        <div class="route-search-line"><input class="text-field" id="lodging-query" maxlength="250" required autocomplete="off"><button class="btn btn-outline" type="submit">검색</button></div>
      </form>
      <div class="route-place-matches" id="lodging-matches"></div>
      <form id="lodging-add-form" class="lodging-form lodging-add-form" hidden>
        <p id="lodging-selected" class="small"></p>
        <label class="field-label" for="lodging-name">저장할 숙소 이름</label>
        <div class="route-search-line"><input class="text-field" id="lodging-name" maxlength="250" required><button class="btn btn-primary" type="submit">저장</button></div>
      </form>
      <p id="lodging-status" class="small" role="status"></p>`);
    view.map = setupLodgingMap(view);
    $('#lodging-account-email').textContent = account.email || '구글 계정으로 로그인됨';
    $('#lodging-logout').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api(view, '/api/account/logout', 'POST');
        window.dispatchEvent(new Event('hangeoreum:account-session-changed'));
        window.google?.accounts?.id?.disableAutoSelect();
        window.dispatchEvent(new CustomEvent('hangeoreum:account-lodgings-updated', {detail:[]}));
        if (!view.signal.aborted) await signedOut(view);
      } catch (error) { if (!view.signal.aborted) report(view, error); }
      finally { button.disabled = false; }
    };

    let selected;
    const search = $('#lodging-search-form');
    const add = $('#lodging-add-form');
    const matches = $('#lodging-matches');
    search.onsubmit = async event => {
      event.preventDefault();
      const query = $('#lodging-query').value.trim();
      if (query.length < 2) return message('숙소 이름이나 주소를 두 글자 이상 입력해 주세요.');
      const button = search.querySelector('button');
      button.disabled = true;
      selected = null;
      add.hidden = true;
      matches.replaceChildren();
      message('숙소를 검색 중이에요…');
      try {
        const params = new URLSearchParams({q:query, purpose:'lodging'});
        const results = (await api(view, '/api/place-search?' + params)).results.filter(isPoint).slice(0, 8);
        if (view.signal.aborted) return;
        matches.innerHTML = results.map((entry, index) => `<button type="button" class="route-place-match" data-lodging-result="${index}"><strong>${escape(entry.name)}</strong><small>${escape(entry.address)}</small></button>`).join('');
        matches.querySelectorAll('button').forEach(button => button.onclick = () => {
          selected = results[Number(button.dataset.lodgingResult)];
          $('#lodging-selected').textContent = selected.address;
          $('#lodging-name').value = selected.name;
          add.hidden = false;
          matches.replaceChildren();
          $('#lodging-name').focus();
        });
        message(results.length ? '저장할 숙소의 주소를 골라 주세요.' : '검색 결과가 없어요. 도로명 주소로 다시 검색해 주세요.');
      } catch (error) { if (!view.signal.aborted) report(view, error); }
      finally { button.disabled = false; }
    };
    add.onsubmit = async event => {
      event.preventDefault();
      if (!selected) return;
      const button = add.querySelector('button');
      button.disabled = true;
      try {
        const {lodging} = await api(view, '/api/account/lodgings', 'POST', {...selected, name:$('#lodging-name').value});
        if (view.signal.aborted) return;
        add.hidden = true;
        selected = null;
        $('#lodging-query').value = '';
        await renderLodgings(view);
        if (!view.signal.aborted) {
          view.map?.focus(lodging.id);
          message('내 숙소에 저장했어요.');
        }
      } catch (error) { if (!view.signal.aborted) report(view, error); }
      finally { button.disabled = false; }
    };
    await renderLodgings(view);
  }

  function report(view, error) {
    if (error.status === 401 || !$('#lodging-status')) failure(view, error);
    else message(error.message);
  }

  function failure(view, error) {
    replaceView(view, '<p id="lodging-status" role="status"></p><button type="button" class="btn btn-outline" id="lodging-retry">다시 시도</button>');
    message(error.message);
    $('#lodging-retry').onclick = () => load(view);
  }

  async function load(view) {
    replaceView(view, '<p id="lodging-status" role="status">내 숙소를 확인 중이에요…</p>');
    try {
      if (!navigator.onLine) return message('내 숙소는 인터넷에 연결하면 볼 수 있어요.');
      const account = await api(view, '/api/account/session');
      if (view.signal.aborted) return;
      if (!account.configured) return message('구글 로그인 연결을 준비 중이에요.');
      if (account.signedIn) await signedIn(view, account);
      else await signedOut(view);
    } catch (error) {
      if (!view.signal.aborted) failure(view, error);
    }
  }

  async function list() {
    if (!navigator.onLine) return [];
    const controller = new AbortController();
    try {
      const {lodgings} = await api({signal:controller.signal}, '/api/account/lodgings');
      return (lodgings || []).filter(isPoint);
    } finally { controller.abort(); }
  }

  function open(choose) {
    if (dialog.open) return;
    const controller = new AbortController();
    active = controller;
    dialog.showModal();
    load({choose, signal:controller.signal});
  }

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    active?.abort();
    body.replaceChildren();
  });
  document.getElementById('open-lodgings').onclick = () => open();
  window.HangeoreumLodgings = Object.freeze({open, list});
})();
