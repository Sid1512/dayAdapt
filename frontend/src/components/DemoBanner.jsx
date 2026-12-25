import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApp } from "../context/AppContext";
import { DEMO_READ_ONLY_EVENT } from "../services/demo";

// Shown on every page while signed in to the demo account: a slim banner with
// ways out, plus a short notice when a visitor tries something read-only.
export default function DemoBanner() {
  const { handleLogout } = useApp();
  const navigate = useNavigate();
  const [noticeVisible, setNoticeVisible] = useState(false);

  useEffect(() => {
    let timer;
    function showNotice() {
      setNoticeVisible(true);
      clearTimeout(timer);
      timer = setTimeout(() => setNoticeVisible(false), 3500);
    }
    window.addEventListener(DEMO_READ_ONLY_EVENT, showNotice);
    return () => {
      window.removeEventListener(DEMO_READ_ONLY_EVENT, showNotice);
      clearTimeout(timer);
    };
  }, []);

  function leaveDemo(target) {
    handleLogout();
    navigate(target, { replace: true });
  }

  return (
    <>
      <div className="sticky top-0 z-50 bg-amber-300/95 text-amber-950 backdrop-blur-md">
        <div className="max-w-md mx-auto px-4 py-2 flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">Demo account · read-only</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => leaveDemo("/onboarding?mode=register")}
              className="font-semibold underline underline-offset-2"
            >
              Create account
            </button>
            <button onClick={() => leaveDemo("/onboarding")} className="opacity-70 hover:opacity-100">
              Exit
            </button>
          </div>
        </div>
      </div>

      {noticeVisible && (
        <div
          role="status"
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-gray-900/95 text-white text-sm px-4 py-3 shadow-xl text-center"
        >
          The demo is read-only. Create an account to save your own wardrobe.
        </div>
      )}
    </>
  );
}
