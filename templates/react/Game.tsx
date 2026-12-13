"use client";
import { useEffect, useState } from "react";

export default function Game({ sdk }: { sdk?: MauriGamesSDK }) {
  const [points, setPoints] = useState(0);
  useEffect(() => {
    sdk?.ready();
  }, [sdk]);
  function collect() {
    const next = points === 3 ? 1 : points + 1;
    if (next === 1) sdk?.startRun();
    if (next === 3) sdk?.finish({ points: next }, "completed");
    setPoints(next);
  }
  return (
    <main
      style={{
        height: "100%",
        display: "grid",
        placeContent: "center",
        textAlign: "center",
        background: "#19372e",
        color: "white",
      }}
    >
      <h1>Соберите три огня</h1>
      <button onClick={collect}>
        {points === 3 ? "Сыграть ещё" : "Зажечь огонь"}
      </button>
      <p aria-live="polite">Огни {points} / 3</p>
    </main>
  );
}
