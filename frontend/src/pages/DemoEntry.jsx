import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useApp } from "../context/AppContext";

// /demo — signs straight into the read-only demo account, then opens Home.
export default function DemoEntry() {
  const { isDemo, startDemo } = useApp();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (isDemo) {
      navigate("/", { replace: true });
      return;
    }
    startDemo()
      .then(() => navigate("/", { replace: true }))
      .catch((err) => setError(err?.message || "The demo is not available right now."));
  }, [isDemo, startDemo, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center p-6 text-center text-white">
      {error ? (
        <div>
          <p className="text-xl font-semibold mb-2">Couldn't open the demo</p>
          <p className="text-white/70 mb-6">{error}</p>
          <Link to="/onboarding" className="underline">Back to DayAdapt</Link>
        </div>
      ) : (
        <div>
          <div className="text-6xl mb-4 animate-bounce">🌤️</div>
          <p className="text-xl font-semibold">Opening the demo…</p>
          <p className="text-white/60 text-sm mt-2">Loading a sample wardrobe for today's weather</p>
        </div>
      )}
    </div>
  );
}
