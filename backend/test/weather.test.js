const test = require('node:test');
const assert = require('node:assert');
const { weatherFromClient } = require('../src/services/weather');

const valid = {
  current: { temperature_2m: 1.9, apparent_temperature: -4.6, weather_code: 61, relative_humidity_2m: 80, wind_speed_10m: 25 },
  hourly: { precipitation_probability: [10, 99, 40] },
  daily: { uv_index_max: [1.2] },
};

test('browser weather is shaped like the server fetch', () => {
  const w = weatherFromClient(valid);
  assert.strictEqual(w.temperature_c, 1.9);
  assert.strictEqual(w.feels_like_c, -4.6);
  assert.strictEqual(w.condition, 'rain');
  assert.strictEqual(w.rain_probability, 0.99);
  assert.strictEqual(w.uv_index, 1.2);
  assert.strictEqual(w.is_rainy_or_snowy, true);
});

test('implausible or missing browser weather is ignored', () => {
  assert.strictEqual(weatherFromClient(undefined), null);
  assert.strictEqual(weatherFromClient({ current: { ...valid.current, temperature_2m: 500 } }), null);
  assert.strictEqual(weatherFromClient({ current: { ...valid.current, temperature_2m: '5' } }), null);
  assert.strictEqual(weatherFromClient({ current: { ...valid.current, weather_code: 1.5 } }), null);
  assert.strictEqual(weatherFromClient({ ...valid, hourly: { precipitation_probability: [150] } }), null);
  assert.strictEqual(weatherFromClient({ ...valid, hourly: { precipitation_probability: new Array(1000).fill(1) } }), null);
});
