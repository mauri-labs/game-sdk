import { measureLink, monitorLink } from '@mauri-labs/multiplayer-sdk/link-metrics';
// Approximate round-trip budgets in milliseconds. These rate playability,
// not bandwidth. A timed quiz tolerates more delay than a real-time rally.
const profiles = {
  realtime: [80, 160, 'Возможна задержка управления'],
  timed: [200, 500, 'Отправляйте ответ до последних секунд'],
  turn: [500, 1200, 'Подтверждение хода может задержаться'],
};

export function quality(profile, samples) {
  const [good, fair, advice] = profiles[profile] ?? profiles.realtime;
  const measured = measureLink(samples, good);
  if (!measured) return { level: 0, text: 'Нет замера связи с сервером' };
  const { median, unstable } = measured;
  let level = median <= good ? 3 : median <= fair ? 2 : 1;
  if (unstable) level = Math.max(1, level - 1);
  const label =
    unstable && level === 1
      ? 'Плохая связь'
      : ['', 'Высокая задержка', 'Приемлемая связь', 'Хорошая связь'][level];
  const detail =
    level < 3
      ? advice
      : profile === 'turn'
        ? 'Для пошаговой игры задержка комфортна'
        : '';
  return {
    level,
    text: label + ' · ' + median + ' мс' + (unstable ? ' · нестабильно' : ''),
    detail,
  };
}

export function monitorConnection(parent, origin, profile, local) {
  const url = new URL('/healthz', origin);
  const box = document.createElement('div');
  box.dataset.connectionQuality = profile;
  box.style.cssText =
    'margin:10px 0 14px;padding:10px 12px;border:1px solid #ffffff24;border-radius:12px;background:#071a1680;text-align:left;font:13px/1.4 system-ui';
  box.title =
    'Оценка сетевой игры по медиане последних запросов к серверу. Время обработки игровых команд может отличаться.';
  const heading = document.createElement('div');
  heading.textContent = 'Игра по сети';
  heading.style.color = '#bed1c9';
  const line = document.createElement('div');
  line.style.cssText =
    'display:flex;align-items:center;gap:9px;margin:3px 0;font-weight:650';
  const bars = document.createElement('span');
  bars.setAttribute('aria-hidden', 'true');
  bars.style.cssText = 'display:flex;align-items:end;gap:2px';
  for (const height of [6, 11, 16]) {
    const bar = document.createElement('i');
    bar.style.cssText =
      'width:4px;border-radius:2px;background:currentColor;opacity:.25;height:' +
      height +
      'px';
    bars.append(bar);
  }
  const text = document.createElement('span');
  text.textContent = 'Измеряем задержку…';
  const detail = document.createElement('div');
  line.append(bars, text);
  box.append(heading, line, detail);
  if (local) {
    const note = document.createElement('div');
    note.style.cssText = 'color:#bed1c9;margin-top:5px';
    note.textContent = 'С компьютером можно играть без сетевой задержки.';
    box.append(note);
  }
  parent.append(box);
  return monitorLink(url, (samples) => {
      const q = quality(profile, samples);
      line.style.color = ['#c5d2cc', '#ffab99', '#ffda86', '#8ceabb'][q.level];
      [...bars.children].forEach(
        (b, i) => (b.style.opacity = i < q.level ? '1' : '.25'),
      );
      text.textContent = q.text;
      detail.textContent = q.detail || '';
  }, () => {
      text.textContent = 'Измеряем задержку…';
      detail.textContent = '';
  });
}
