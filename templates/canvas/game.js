const sdk = window.MauriGames;
const button = document.querySelector("button");
const status = document.querySelector("p");
const ctx = document.querySelector("canvas").getContext("2d");
let points = 0;
function paint() {
  ctx.clearRect(0, 0, 160, 160);
  ctx.fillStyle = ["#efb846", "#f79e66", "#f9d866", "#9ac8a0"][points];
  ctx.beginPath();
  ctx.arc(80, 80, 36 + 7 * points, 0, Math.PI * 2);
  ctx.fill();
  status.textContent =
    points === 3
      ? "Три огня! Нажмите, чтобы сыграть ещё."
      : "Огни " + points + " / 3";
}
button.onclick = () => {
  if (points === 3) points = 0;
  if (!points) sdk.startRun();
  points++;
  if (points === 3) sdk.finish({ points }, "completed");
  paint();
};
paint();
sdk.ready();
