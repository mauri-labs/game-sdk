import Phaser from "phaser";
class Lights extends Phaser.Scene {
  create() {
    const sdk = window.MauriGames;
    const text = this.add
      .text(180, 150, "Соберите три огня", { fontSize: "22px" })
      .setOrigin(0.5);
    const light = this.add.circle(180, 260, 54, 0xffc96a).setInteractive();
    let points = 0;
    const collect = () => {
      if (points === 3) points = 0;
      if (!points) sdk.startRun();
      points++;
      text.setText(
        points === 3 ? "Готово! Ещё раз?" : "Огни " + points + " / 3",
      );
      if (points === 3) sdk.finish({ points }, "completed");
    };
    light.on("pointerdown", collect);
    this.input.keyboard?.on("keydown-SPACE", collect);
    sdk.ready();
  }
}
new Phaser.Game({
  type: Phaser.AUTO,
  parent: "game",
  backgroundColor: "#12231f",
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: 360,
    height: 480,
  },
  scene: Lights,
});
