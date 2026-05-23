import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import "./Overlay.css";

const TURTLE_SIZE = 72;

function makeTurtle(id, screenWidth) {
  const fromLeft = id % 2 === 0;
  return {
    id,
    x: fromLeft ? -(TURTLE_SIZE + id * 50) : screenWidth + TURTLE_SIZE + id * 50,
    y: Math.random() * 100 + 30,
    speed: (Math.random() * 1.5 + 0.8) * (fromLeft ? 1 : -1),
    fromLeft,
  };
}

export default function Overlay() {
  const canvasRef = useRef(null);
  const turtlesRef = useRef([]);
  const animFrameRef = useRef(null);
  const countRef = useRef(6);

  const initCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // 숨겨진 창에서 innerWidth가 0일 수 있으므로 최솟값 보장
    canvas.width = Math.max(window.innerWidth, 800);
    canvas.height = Math.max(window.innerHeight, 220);
    turtlesRef.current = Array.from(
      { length: countRef.current },
      (_, i) => makeTurtle(i, canvas.width)
    );
  };

  const startLoop = () => {
    cancelAnimationFrame(animFrameRef.current);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    let tick = 0;

    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      tick++;
      turtlesRef.current = turtlesRef.current.map((t) => {
        const nx = t.x + t.speed;
        const wrapped = t.fromLeft
          ? nx > canvas.width + TURTLE_SIZE
          : nx < -TURTLE_SIZE;
        const next = wrapped ? makeTurtle(t.id, canvas.width) : { ...t, x: nx };
        const bob = Math.floor(tick / 10) % 2 === 0 ? 0 : 4;

        ctx.save();
        if (!next.fromLeft) {
          ctx.translate(next.x + TURTLE_SIZE / 2, next.y + TURTLE_SIZE / 2);
          ctx.scale(-1, 1);
          ctx.translate(-(next.x + TURTLE_SIZE / 2), -(next.y + TURTLE_SIZE / 2));
        }
        ctx.font = `${TURTLE_SIZE}px serif`;
        ctx.textBaseline = "top";
        ctx.globalAlpha = 0.92;
        ctx.fillText("🐢", next.x, next.y + bob);
        ctx.restore();
        return next;
      });
      animFrameRef.current = requestAnimationFrame(draw);
    };
    draw();
  };

  useEffect(() => {
    initCanvas();
    startLoop();

    const handleResize = () => {
      initCanvas();
    };
    window.addEventListener("resize", handleResize);

    // Rust에서 show 할 때마다 overlay-reset 이벤트 수신 → 재초기화
    const unlisten = listen("overlay-reset", () => {
      setTimeout(() => {
        initCanvas();
        startLoop();
      }, 50); // 창 크기 확정 후 실행
    });

    return () => {
      window.removeEventListener("resize", handleResize);
      cancelAnimationFrame(animFrameRef.current);
      unlisten.then((fn) => fn());
    };
  }, []);

  return (
    <div className="overlay-root">
      <canvas ref={canvasRef} className="turtle-canvas" />
    </div>
  );
}
