const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('./load-public-engine.cjs');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/trip-days.js'),'utf8'),{window});
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/regions.js'),'utf8'),{window});
const tripDays = window.HangeoreumTripDays;
const {daejeon} = window.HangeoreumRegions;
const load = (filename) => JSON.parse(fs.readFileSync(path.join(__dirname,'../public',filename),'utf8'));

async function main() {
  const dates = tripDays.travelDates('2026-12-30',4);
  assert.deepEqual(Array.from(dates),['2026-12-30','2026-12-31','2027-01-01','2027-01-02']);
  assert.equal(tripDays.travelDates('2026-02-29',2).length,0);
  assert.equal(tripDays.travelDates('2026-12-30',5).length,0);

  const places = load('daejeon-places.json').places.filter(place => Number.isFinite(place.lat) && Number.isFinite(place.lon));
  const anchor = daejeon.station;
  engine.configureRegion('daejeon');
  const validate = (place,minute,duration,date) => {
    const hours = engine.datedHours(place,date);
    if (hours?.closed || (hours?.open && (minute < engine.minutes(hours.open) || minute + duration > engine.minutes(hours.close)))) {
      return {kind:'bad'};
    }
    return {kind:'ok'};
  };
  const used = new Set();
  const days = await tripDays.generate({
    dates,places,origin:anchor,destination:anchor,
    generateDay:async ({date,places:available}) => {
      assert.ok(available.every(place => !used.has(place.id)));
      const input = {places:available,origin:anchor,destination:anchor,date,start:'10:00',end:'18:00',
        theme:'balanced',maxStops:6,variants:1,allowRestStops:true,validate};
      const route = engine.estimateDay(input);
      assert.ok(route?.rows.length, date);
      for (const row of route.rows) {
        assert.ok(!used.has(row.placeId));
        assert.equal(row.result.kind,'ok');
        used.add(row.placeId);
      }
      return route;
    }
  });
  assert.equal(days.length,4);
  assert.ok(days.every(day => day.route.originName === anchor.name && day.route.destinationName === anchor.name));
  assert.ok(days.every(day => day.route.endArrival <= 18*60));

  const {gyeongju} = window.HangeoreumRegions;
  const gyeongjuPlaces = load('gyeongju-places.json').places.filter(place =>
    Number.isFinite(place.lat) && Number.isFinite(place.lon) && !place.accessConstraint);
  engine.configureRegion('gyeongju');
  const district = engine.estimateDistrictDay({
    places:gyeongjuPlaces, origin:gyeongju.station, destination:gyeongju.station,
    date:'2026-12-10', start:'10:00', end:'18:00', theme:'balanced',
    allowRestStops:true, maxStops:6, variants:1, validate
  });
  assert.ok(district?.estimated && district.districtName);
  assert.equal(district.transferMinutes,60);
  assert.ok(district.rows[0].minute >= 11*60 && district.endArrival <= 17*60);

  const alternate = {...places[0], id:'same-place-alternate-id'};
  const unique = await tripDays.generate({
    dates,places:[anchor,places[0],alternate],origin:anchor,destination:anchor,
    generateDay:async ({places:available}) => {
      assert.equal(available.length,1);
      return {rows:[{placeId:available[0].id}]};
    }
  });
  assert.equal(unique.filter(day => day.route).length,1);
  await assert.rejects(tripDays.generate({
    dates,places:[places[0]],origin:anchor,destination:anchor,
    generateDay:async () => ({rows:[{placeId:places[0].id},{placeId:places[0].id}]})
  }), /중복/);

  const draft = {id:'one',tripId:'trip'};
  const lookup = id => places.find(place => place.id === id);
  const other = {id:'two',tripId:'trip',entries:{600:{placeId:places[0].id}}};
  const entry = {name:places[0].name,locationText:places[0].locationText};
  assert.equal(tripDays.conflict([other],draft,entry,lookup),other);
  assert.equal(tripDays.conflict([other],{...draft,tripId:'another'},entry,lookup),null);
  assert.equal(tripDays.conflict([other],{...draft,id:'two'},entry,lookup),null);
  console.log('PASS: four-day date rollover, repeated endpoints, no duplicate visits, empty days, edit conflict.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
