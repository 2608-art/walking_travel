(() => {
  'use strict';

  const counts = Object.freeze([2, 3, 4]);
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  function samePlace(a, b) {
    if (!a || !b) return false;
    if (a.id && a.id === b.id) return true;
    const name = normalize(a.name);
    if (!name || name !== normalize(b.name)) return false;
    const address = normalize(a.locationText);
    const otherAddress = normalize(b.locationText);
    return !address || !otherAddress || address === otherAddress;
  }

  function travelDates(start, count) {
    if (!counts.includes(count) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return [];
    const first = new Date(start + 'T12:00:00Z');
    if (!Number.isFinite(+first) || first.toISOString().slice(0, 10) !== start) return [];
    return Array.from({length:count}, (_, index) => {
      const date = new Date(first);
      date.setUTCDate(date.getUTCDate() + index);
      return date.toISOString().slice(0, 10);
    });
  }

  async function generate({dates, places, origin, destination, generateDay, onDay = () => {}, cancelled = () => false}) {
    const unique = [];
    for (const place of places) {
      if ([origin, destination, ...unique].some(other => samePlace(place, other))) continue;
      unique.push(place);
    }
    const days = [];
    const used = new Set();
    for (const date of dates) {
      if (cancelled()) return [];
      onDay(days.length + 1);
      const available = unique.filter(place => !used.has(place.id));
      const route = available.length ? await generateDay({date, places:available}) : null;
      if (cancelled()) return [];
      if (route) {
        const remainingIds = new Set(available.map(place => place.id));
        for (const row of route.rows) {
          if (!remainingIds.delete(row.placeId)) throw new Error('중복 장소가 있는 추천 일정입니다.');
          used.add(row.placeId);
        }
      }
      days.push({date, route:route?.rows.length ? route : null});
    }
    return days;
  }

  function conflict(plans, draft, entry, lookup) {
    if (!draft.tripId) return null;
    const place = lookup(entry.placeId) || {...entry, id:entry.placeId};
    return plans.find(day => day.tripId === draft.tripId && day.id !== draft.id &&
      Object.values(day.entries || {}).some(other =>
        samePlace(place, lookup(other.placeId) || {...other, id:other.placeId}))) || null;
  }

  window.HangeoreumTripDays = {counts, samePlace, travelDates, generate, conflict};
})();
