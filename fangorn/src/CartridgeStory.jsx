import { useLayoutEffect, useRef, useState } from 'react';
import { ConsoleFace, GameCart, Slot } from './Cartridge';
import styles from './CartridgeStory.module.css';

const agents = ['Claude', 'ChatGPT', 'Gemini', 'DeepSeek'];
const runes = [
  { name: 'Horse', path: 'M4 21V5L12 13L20 5V21M4 16L12 8L20 16' },
  { name: 'Crane', path: 'M12 22V3L20 8H12L4 3L8 14H16L12 19' },
  { name: 'Tiger', path: 'M12 22V3M3 4L12 12L21 4M4 12L12 19L20 12' },
];

function Rune({ index }) {
  return <path d={runes[index].path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />;
}

const clamp = (n) => Math.max(0, Math.min(1, n));

function Hardware({ scene, lessons }) {
  // Each swap has three parts. Eject, slide the next console in, then seat the cartridge.
  const swap = clamp((scene - 1.1) / 1.55) * 3;
  const phase = clamp(((swap % 1) - 0.2) / 0.6);
  const rail = Math.floor(swap) + clamp((phase - 0.25) * 2);
  const lift = Math.min(1, phase * 4, (1 - phase) * 4);
  const seated = clamp((scene - 0.4) * 2) * (1 - lift);
  const position = (i) => `translate(${(i - rail) * 320} 0)`;
  return (
    <svg viewBox="0 -28 320 290" className={styles.art} aria-hidden="true" data-on={seated === 1}>
      {agents.map((name, i) => <g key={name} transform={position(i)}><Slot /></g>)}
      <GameCart name="Kung Fu" subtitle={lessons.map(i => runes[i].name).join(' + ')}
        offset={`translate(0 ${-34 + 90 * seated})`}>
        {lessons.map((index, i) => (
          <g key={index} transform={`translate(${190 - 17 * i} 38) scale(.69)`}>
            <g className={styles.engraving}><Rune index={index} /></g>
          </g>
        ))}
      </GameCart>
      {agents.map((name, i) => <g key={name} transform={position(i)}><ConsoleFace name={name.toUpperCase()} /></g>)}
    </svg>
  );
}

export default function CartridgeStory() {
  const story = useRef(null);
  const [scene, setScene] = useState(0);
  const [first, setFirst] = useState(null);
  const [extra, setExtra] = useState(null);
  // Scrolling alone plays the example. A reader can choose their own lessons at either end.
  const start = first ?? 0;
  const lessons = extra === null ? [start] : [start, extra];
  useLayoutEffect(() => {
    const track = story.current;
    const art = track.firstElementChild;
    const steps = [...track.lastElementChild.children];
    let frame;
    function draw() {
      const stickyTop = parseFloat(getComputedStyle(art).top);
      if (!Number.isFinite(stickyTop)) return setScene(1);
      const center = stickyTop + art.offsetHeight / 2;
      const focus = window.matchMedia('(max-width: 740px)').matches
        ? center + art.offsetHeight / 2 + (window.innerHeight - stickyTop - art.offsetHeight) / 2
        : center;
      const offsets = steps.map(step => {
        const rect = step.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      let next = 0;
      for (let i = 1; i < offsets.length; i++) {
        next += clamp((focus - offsets[i - 1]) / (offsets[i] - offsets[i - 1]));
      }
      setScene(next);
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    }
    const observer = new ResizeObserver(schedule);
    [track, art, ...steps].forEach(el => observer.observe(el));
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    draw();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  function choices(updating) {
    return (
      <div className={styles.runes} role="group" aria-label={updating ? 'Add a lesson' : 'Choose your first lesson'}>
        {runes.map(({ name }, i) => updating && i === start ? null : (
          <button key={name} type="button" aria-pressed={(updating ? extra : first) === i}
            onClick={() => {
              if (updating) setExtra(i === extra ? null : i);
              else { setFirst(i); if (extra === i) setExtra(null); }
            }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><Rune index={i} /></svg>
            {name}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className={styles.story} ref={story}>
      <div className={styles.stage}>
        <Hardware scene={scene} lessons={first === null && scene < 0.32 && extra === null ? [] : lessons} />
      </div>
      <div className={styles.chapters}>
        <div>
          <h2>Give your agent a second brain</h2>
          <p>Remember when Neo plugs in and suddenly knows kung fu in <em>The Matrix</em>? Imagine plugging your agent into your own notebook. It can look up any lesson you’ve written, without retraining.</p>
          <h3>Craft your cartridge</h3>
          <p>Play the runewright. Pick a rune to engrave one kung fu lesson on your cartridge.</p>
          {choices(false)}
          <small role="status">{first === null ? 'Or scroll to try the horse stance ↓' : `Engraved the ${runes[start].name.toLowerCase()} stance. Scroll to plug it in ↓`}</small>
        </div>
        <div>
          <h2>Plug it into Claude</h2>
          <p>Ask Claude what you’re practicing today. It can look up the {runes[start].name.toLowerCase()} stance in your notes, even if you’ve never mentioned it in chat.</p>
          <a className={styles.guide} href="#start">Connect your own agent with MCP ↓</a>
        </div>
        <div>
          <h2>One cartridge, any console</h2>
          <p>Move from Claude to ChatGPT, Gemini, or DeepSeek. Your second brain stays in Fangorn Cloud. Connect each agent through an app that supports remote MCP and the same lessons are there.</p>
        </div>
        <div>
          <h2>Teach them all at once</h2>
          <p>Engrave another rune. Every connected agent can look up the new lesson the next time you ask.</p>
          {choices(true)}
          <small role="status">{extra === null ? 'Choose a second stance to add it.' : `All four can now read both lessons — ${runes[start].name} and ${runes[extra].name}.`}</small>
        </div>
      </div>
    </div>
  );
}
