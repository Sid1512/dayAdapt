import { api } from "./api";
import { locationDate } from "./weather";

export async function getRecommendation({ date, activity, mood, location, weather }) {
  const c = weather?.current;
  return await api.post("/recommendations", {
    date: date || locationDate(c?.time, weather?.timezone),
    activity,
    mood,
    location,
    // The server's own weather calls get rate-limited, so send what this page already loaded.
    weather: c
      ? {
          current: {
            temperature_2m: c.temperature_2m,
            apparent_temperature: c.apparent_temperature,
            weather_code: c.weather_code,
            relative_humidity_2m: c.relative_humidity_2m,
            wind_speed_10m: c.wind_speed_10m,
          },
          hourly: { precipitation_probability: weather.hourly?.precipitation_probability?.slice(0, 24) },
          daily: { uv_index_max: weather.daily?.uv_index_max },
        }
      : undefined,
  });
}