import { createContext, useContext, useState, useEffect } from "react";
import { getProfile } from "../services/user";
import { getWardrobe } from "../services/wardrobe";
import { getWeather, getAirQuality, getUserLocation, reverseGeocode } from "../services/weather";
import { isLoggedIn, logout, loginDemo } from "../services/auth";

const AppContext = createContext();

export function AppProvider({ children }) {
  const [user, setUser] = useState(null);
  const [weather, setWeather] = useState(null);
  const [wardrobe, setWardrobe] = useState([]);
  const [loading, setLoading] = useState(true);
  const [location, setLocation] = useState(null);
  const [place, setPlace] = useState(null);

  useEffect(() => {
    initialize();
  }, []);

  async function initialize() {
    try {
      // Load weather regardless of auth state
      await fetchWeather();

      // If logged in, load user profile and wardrobe
      if (isLoggedIn()) {
        await fetchUserAndWardrobe();
      }
    } catch (err) {
      console.error("Init error:", err);
    } finally {
      setLoading(false);
    }
  }

  async function fetchUserAndWardrobe() {
    try {
      // Set both together: Home asks Claude for an outfit as soon as a user exists,
      // so a user without the wardrobe yet would cost a second, wasted call.
      const [profile, wardrobeData] = await Promise.all([getProfile(), getWardrobe()]);
      setWardrobe(wardrobeData.items || []);
      setUser(profile);
    } catch (err) {
      console.error("Failed to load user/wardrobe:", err);
      // If profile fetch fails with 401, user is not authenticated
      if (err.status === 401) {
        logout();
        setUser(null);
      }
    }
  }

  async function fetchWeatherForCoords(lat, lon, fromDevice) {
    // Fetch weather first so we have current.time in the location's timezone,
    // then pass it to getAirQuality so it matches the correct hourly AQI slot.
    const weatherData = await getWeather(lat, lon);
    const currentTime = weatherData?.current?.time ?? null;
    const [environmental, name] = await Promise.all([
      getAirQuality(lat, lon, currentTime),
      reverseGeocode(lat, lon, fromDevice),
    ]);
    return { weatherData, environmental, name };
  }

  async function fetchWeather() {
    try {
      const loc = await getUserLocation();
      setLocation(loc);
      const { weatherData, environmental, name } = await fetchWeatherForCoords(loc.lat, loc.lon, true);
      setWeather({ ...weatherData, environmental });
      setPlace(name);
    } catch {
      // Location denied, unavailable or unanswered: show a real, familiar city.
      const [fallbackLat, fallbackLon] = [40.7128, -74.006]; // New York
      // Set before weather: Home asks for a recommendation as soon as weather arrives.
      setLocation({ lat: fallbackLat, lon: fallbackLon });

      const { weatherData, environmental, name } = await fetchWeatherForCoords(fallbackLat, fallbackLon, false);
      setWeather({ ...weatherData, environmental });
      setPlace(name);
    }
  }

  async function refreshWardrobe() {
    try {
      const wardrobeData = await getWardrobe();
      setWardrobe(wardrobeData.items || []);
    } catch (err) {
      console.error("Failed to refresh wardrobe:", err);
    }
  }

  async function refreshUser() {
    try {
      const profile = await getProfile();
      setUser(profile);
    } catch (err) {
      console.error("Failed to refresh user:", err);
    }
  }

  // Sign in to the shared read-only demo account. Throws if it isn't available.
  async function startDemo() {
    logout();
    await loginDemo();
    const [profile, wardrobeData] = await Promise.all([getProfile(), getWardrobe()]);
    setWardrobe(wardrobeData.items || []);
    setUser(profile);
  }

  function handleLogout() {
    logout();
    setUser(null);
    setWardrobe([]);
  }

  return (
    <AppContext.Provider
      value={{
        user,
        isDemo: Boolean(user?.is_demo),
        startDemo,
        setUser,
        weather,
        wardrobe,
        setWardrobe,
        loading,
        location,
        place,
        refreshWardrobe,
        refreshUser,
        handleLogout,
        fetchUserAndWardrobe,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  return useContext(AppContext);
}