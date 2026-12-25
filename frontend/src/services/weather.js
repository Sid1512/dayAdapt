export async function getWeather(lat, lon) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,uv_index&hourly=temperature_2m,precipitation_probability&daily=uv_index_max&timezone=auto&forecast_days=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Weather API error: ${res.status}`);
  return await res.json();
}

export async function getAirQuality(lat, lon, currentTime) {
  try {
    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=us_aqi,grass_pollen,birch_pollen,ragweed_pollen&timezone=auto&forecast_days=1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Air quality API error: ${res.status}`);
    const data = await res.json();

    const hourlyTime = Array.isArray(data?.hourly?.time) ? data.hourly.time : [];
    // Use the location's current time from the weather response (e.g. "2026-03-01T14:30")
    // which is already in the location's local timezone — same as the AQI hourly times.
    // Fallback to device UTC only if not available (will be off in non-UTC timezones).
    const localHour = currentTime
      ? String(currentTime).slice(0, 13)
      : new Date().toISOString().slice(0, 13);
    let idx = hourlyTime.findIndex((t) => String(t).slice(0, 13) === localHour);
    if (idx < 0) idx = 0;
    const pick = (arr) => (Array.isArray(arr) && arr.length > idx ? arr[idx] : null);
    return {
      us_aqi: pick(data?.hourly?.us_aqi),
      // Pollen in grains/m³; Open-Meteo only covers Europe, elsewhere these are null.
      pollen_grass: pick(data?.hourly?.grass_pollen),
      pollen_tree: pick(data?.hourly?.birch_pollen),
      pollen_weed: pick(data?.hourly?.ragweed_pollen),
    };
  } catch {
    // Unknown, not invented: the UI shows "—" and skips air/pollen nudges.
    return { us_aqi: null, pollen_grass: null, pollen_tree: null, pollen_weed: null };
  }
}

export function getWeatherDescription(code) {
  if (code === 0) return { label: "Clear Sky", icon: "☀️", risk: "low" };
  if (code <= 3) return { label: "Partly Cloudy", icon: "⛅", risk: "low" };
  if (code <= 48) return { label: "Foggy", icon: "🌫️", risk: "medium" };
  if (code <= 67) return { label: "Rainy", icon: "🌧️", risk: "high" };
  if (code <= 77) return { label: "Snowy", icon: "❄️", risk: "high" };
  if (code <= 82) return { label: "Showers", icon: "🌦️", risk: "medium" };
  if (code <= 99) return { label: "Thunderstorm", icon: "⛈️", risk: "high" };
  return { label: "Unknown", icon: "🌡️", risk: "low" };
}

export function getUserLocation() {
  return new Promise((resolve, reject) => {
    // Our own timer: some browsers never answer if the prompt is dismissed, and the
    // API's `timeout` option doesn't count time spent waiting on the prompt.
    const timer = setTimeout(() => reject(new Error("Location timed out")), 10000);
    navigator.geolocation.getCurrentPosition(
      (pos) => { clearTimeout(timer); resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }); },
      (err) => { clearTimeout(timer); reject(err); },
      { timeout: 8000, maximumAge: 10 * 60 * 1000 }
    );
  });
}

/**
 * Returns today's date as YYYY-MM-DD using the location's current time.
 * Prefers weather.current.time (e.g. "2026-03-01T14:30") which is already
 * expressed in local time at the location. Falls back to IANA timezone string,
 * then device local time.
 */
export function locationDate(currentTime, timezone) {
  // Primary: currentTime from Open-Meteo e.g. "2026-03-01T14:30"
  if (currentTime && typeof currentTime === "string" && currentTime.includes("T")) {
    return currentTime.split("T")[0];
  }
  // Secondary: IANA timezone string e.g. "America/New_York"
  if (timezone && typeof timezone === "string" && !timezone.includes("T")) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date());
      const get = (type) => parts.find((p) => p.type === type).value;
      return `${get("year")}-${get("month")}-${get("day")}`;
    } catch {
      // fall through to device local
    }
  }
  // Final fallback: device local date
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function fetchJson(url) {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

const overlaps = (a, b) => Boolean(a && b && (a.includes(b) || b.includes(a)));

/**
 * { city, detail } for the weather card, e.g. { city: "Tokyo", detail: "Izumi, Suginami" }.
 * Nominatim gives the fine detail but no reliable city (Tokyo comes back as a ward), so
 * BigDataCloud supplies the city. Its free client API may only be used with the device's
 * real location, so the fallback city skips it.
 */
export async function reverseGeocode(lat, lon, fromDevice) {
  const [nomi, bdc] = await Promise.all([
    fetchJson(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&accept-language=en`),
    fromDevice
      ? fetchJson(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`)
      : null,
  ]);
  const a = nomi?.address || {};
  const city = bdc?.city || a.city || a.town || a.village || a.municipality || a.county || a.state || a.country || "Unknown location";
  const parts = [];
  for (const part of [a.quarter || a.suburb || a.neighbourhood || a.road, a.city]) {
    if (part && !overlaps(part, city) && !parts.some((p) => overlaps(p, part))) parts.push(part);
  }
  return { city, detail: parts.join(", ") || null };
}
