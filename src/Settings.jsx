import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
// eslint-disable-next-line no-unused-vars
import "./Settings.css";

// 얼굴이 프레임의 이 비율 이상이면 "너무 가까움" (가까울수록 faceRatio가 커짐)
// ratio ∝ 1/distance → threshold = 0.20 * 60 / D
const CLOSE_THRESHOLD_MAP = {
  40: 0.30,
  50: 0.24,
  60: 0.20,
  70: 0.17,
  80: 0.15,
  90: 0.13,
};

function getThreshold(distanceCm) {
  const keys = Object.keys(CLOSE_THRESHOLD_MAP).map(Number).sort((a, b) => a - b);
  const closest = keys.reduce((prev, cur) =>
    Math.abs(cur - distanceCm) < Math.abs(prev - distanceCm) ? cur : prev
  );
  return CLOSE_THRESHOLD_MAP[closest];
}

export default function Settings() {
  const [monitoring, setMonitoring] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [distanceCm, setDistanceCm] = useState(60);
  const [turtleCount, setTurtleCount] = useState(6);
  const [sensitivity, setSensitivity] = useState(3);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [todayCount, setTodayCount] = useState(0);
  const [status, setStatus] = useState("대기 중");
  const [debugRatio, setDebugRatio] = useState(null);

  const tooCloseFrames = useRef(0);
  const overlayVisible = useRef(false);
  const unlistenRef = useRef(null);
  const hideTimerRef = useRef(null);
  const lastEventRef = useRef(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    isEnabled().then(setAutostart).catch(() => {});
    invoke("get_today_count").then((n) => setTodayCount(n)).catch(() => {});
  }, []);

  useEffect(() => {
    let unlistenStopped;
    if (monitoring) {
      invoke("start_detection").catch(console.error);
      setupListener();
      // Swift 프로세스가 죽으면 자동 재시작
      listen("detection-stopped", () => {
        setConnected(false);
        invoke("start_detection").catch(console.error);
      }).then((fn) => { unlistenStopped = fn; });
    } else {
      invoke("stop_detection").catch(console.error);
      invoke("set_overlay_visible", { visible: false });
      overlayVisible.current = false;
      tooCloseFrames.current = 0;
      setConnected(false);
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      setStatus("대기 중");
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
    }
    return () => {
      if (unlistenRef.current) unlistenRef.current();
      if (unlistenStopped) unlistenStopped();
    };
  }, [monitoring]);

  const setupListener = async () => {
    if (unlistenRef.current) unlistenRef.current();

    // sensitivity 1~5 → 필요 연속 프레임 수 (5~1)
    const requiredFrames = Math.max(1, 6 - sensitivity);

    unlistenRef.current = await listen("face-detection", (event) => {
      const { faceRatio, detected } = event.payload;
      const threshold = getThreshold(distanceCm);
      lastEventRef.current = Date.now();
      setConnected(true);
      if (detected) setDebugRatio(faceRatio);

      if (detected && faceRatio >= threshold) {
        tooCloseFrames.current += 1;
        setStatus("너무 가까움! 😰");

        if (tooCloseFrames.current >= requiredFrames && !overlayVisible.current) {
          overlayVisible.current = true;
          invoke("set_overlay_visible", { visible: true });
          invoke("record_alert");
          setTodayCount((c) => c + 1);
          if (soundEnabled) playBeep();
        }

        // 마지막 "너무 가까움" 판정으로부터 2초 뒤에 거북이 숨김
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
          overlayVisible.current = false;
          tooCloseFrames.current = 0;
          invoke("set_overlay_visible", { visible: false });
          hideTimerRef.current = null;
        }, 2000);
      } else {
        setStatus(detected ? "✅ 안전한 거리" : "👤 얼굴 감지 중...");
      }
    });
  };

  // sensitivity가 바뀌면 리스너 갱신
  useEffect(() => {
    if (monitoring) setupListener();
  }, [sensitivity, distanceCm, soundEnabled]);

  const playBeep = () => {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      osc.connect(ctx.destination);
      osc.frequency.value = 440;
      osc.start();
      osc.stop(ctx.currentTime + 0.2);
    } catch {}
  };

  const handleAutostart = async (val) => {
    if (val) await enable();
    else await disable();
    setAutostart(val);
  };

  return (
    <div className="settings-root">
      <header className="settings-header">
        <span className="header-emoji">🐢</span>
        <h1>Facing Turtle</h1>
        <p className="subtitle">거북목 방지 도우미</p>
      </header>

      <div className="card">
        <div className="card-row">
          <span className="label">모니터링</span>
          <button
            className={`toggle-btn ${monitoring ? "on" : "off"}`}
            onClick={() => setMonitoring((m) => !m)}
          >
            {monitoring ? "ON" : "OFF"}
          </button>
        </div>
        {monitoring && (
          <div className="status-row">
            <span
              style={{ width: 8, height: 8, borderRadius: "50%", background: connected ? "#4caf50" : "#f44336", display: "inline-block", marginRight: 6 }}
            />
            <span className="status-text">{status}</span>
            {debugRatio !== null && (
              <span style={{ fontSize: "11px", color: "#888", marginLeft: "8px" }}>
                ratio: {debugRatio.toFixed(4)} / threshold: {getThreshold(distanceCm).toFixed(4)}
              </span>
            )}
          </div>
        )}
        <div className="stat-row">
          <span>오늘 경고 횟수</span>
          <span className="stat-value">{todayCount}회</span>
        </div>
      </div>

      <div className="card">
        <h2>설정</h2>

        <div className="setting-row">
          <label>경고 거리</label>
          <div className="slider-group">
            <input
              type="range"
              min="40"
              max="90"
              step="10"
              value={distanceCm}
              onChange={(e) => setDistanceCm(+e.target.value)}
            />
            <span className="slider-val">{distanceCm}cm</span>
          </div>
        </div>

        <div className="setting-row">
          <label>거북이 수</label>
          <div className="slider-group">
            <input
              type="range"
              min="2"
              max="12"
              value={turtleCount}
              onChange={(e) => setTurtleCount(+e.target.value)}
            />
            <span className="slider-val">{turtleCount}마리</span>
          </div>
        </div>

        <div className="setting-row">
          <label>감지 민감도</label>
          <div className="slider-group">
            <input
              type="range"
              min="1"
              max="5"
              value={sensitivity}
              onChange={(e) => setSensitivity(+e.target.value)}
            />
            <span className="slider-val">
              {["", "낮음", "약간낮음", "보통", "약간높음", "높음"][sensitivity]}
            </span>
          </div>
        </div>

        <div className="setting-row">
          <label>소리 알림</label>
          <input
            type="checkbox"
            checked={soundEnabled}
            onChange={(e) => setSoundEnabled(e.target.checked)}
          />
        </div>

        <div className="setting-row">
          <label>로그인 시 자동 시작</label>
          <input
            type="checkbox"
            checked={autostart}
            onChange={(e) => handleAutostart(e.target.checked)}
          />
        </div>
      </div>

      <div className="card preview-card">
        <h2>미리보기</h2>
        <div className="preview-btns">
          <button
            className="preview-btn"
            onClick={() => invoke("set_overlay_visible", { visible: true })}
          >
            🐢 거북이 등장
          </button>
          <button
            className="preview-btn secondary"
            onClick={() => invoke("set_overlay_visible", { visible: false })}
          >
            숨기기
          </button>
        </div>
      </div>
    </div>
  );
}
