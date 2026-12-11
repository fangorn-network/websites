// A 15-second replay of one real agent session against staging (captured 2026-12-09): find → gist → search → get on
// polyhaven-mirror, then a priced view answering 402. Every value below is from those answers; the timings are theirs.
import { useEffect, useRef, useState } from 'react';
import styles from './Demo.module.css';

const PROMPT = 'Find me a weathered wooden barrel texture for my game.';

// `at`: ms from the start of the loop that the beat shows.
const BEATS = [
  {
    at: 1800, tool: 'find', where: 'fangorn.network', args: '"PBR textures and 3D models for a game"', ms: 546,
    body: (
      <div className={styles.row}>
        <code className={styles.repo}>polyhaven-mirror</code>
        <span className={styles.meta}>2,407 records · 0.51</span>
        <span className={styles.holds}>Plastered Stone Wall; Floor Pavement; Wood Planks; Metal Toolbox; Old Military Crate</span>
      </div>
    ),
  },
  {
    at: 4300, tool: 'gist', where: 'polyhaven-mirror', args: '', ms: 112,
    body: (
      <div className={styles.chips}>
        {[['Walls', 241], ['Floors', 236], ['Wood', 170], ['Metal props', 160], ['Crates', 159], ['Ground', 158], ['Sky HDRIs', 139], ['Interiors', 106]].map(([n, c]) => (
          <span key={n} className={styles.chip}>{n} <b>{c}</b></span>
        ))}
      </div>
    ),
  },
  {
    at: 6800, tool: 'search', where: 'polyhaven-mirror', args: '"wooden barrel"', ms: 427,
    body: (
      <ol className={styles.hits}>
        <li><code>wooden_barrel</code></li>
        <li><code>wine_barrel_01</code></li>
        <li><code>wooden_barrels_01</code></li>
      </ol>
    ),
  },
  {
    at: 9000, tool: 'get', where: 'polyhaven-mirror', args: 'wooden_barrel', ms: 2875,
    body: (
      <div className={styles.asset}>
        <img src="/demo/wooden-barrel.webp" alt="" width="64" height="64" />
        <div>
          <strong>Wooden Barrel</strong>
          <span className={styles.meta}>CC0 · up to 8K · gltf, blend, mtlx · Dimitrios Savva</span>
          <code className={styles.cid}>bafyreig7p6qn…w4ohhu</code>
        </div>
      </div>
    ),
  },
  {
    at: 11600, tool: 'search', where: 'usdc-payment-parameters', args: '"USDC on Base"', ms: 111, priced: true,
    body: (
      <div className={styles.paid}>
        <strong>402 Payment Required</strong>
        <span>$0.01 USDC · exact · to 0x55Cf…4028</span>
      </div>
    ),
  },
];
const LOOP = 15500;
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function Demo() {
  const [shown, setShown] = useState(() => (still() ? BEATS.length : 0));
  const [run, setRun] = useState(0); // bumps each loop, so the prompt types again
  const box = useRef(null);

  useEffect(() => {
    if (still()) return;
    let timers = [], visible = false;
    const stop = () => { timers.forEach(clearTimeout); timers = []; };
    const start = () => {
      stop();
      setShown(0);
      setRun((r) => r + 1);
      BEATS.forEach((b, i) => timers.push(setTimeout(() => setShown(i + 1), b.at)));
      timers.push(setTimeout(start, LOOP));
    };
    // Plays only while it's on screen and the tab is in front; starts over when it comes back.
    const sync = () => { const on = visible && !document.hidden; if (on && !timers.length) start(); else if (!on) stop(); };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }, { threshold: 0.35 });
    io.observe(box.current);
    document.addEventListener('visibilitychange', sync);
    return () => { stop(); io.disconnect(); document.removeEventListener('visibilitychange', sync); };
  }, []);

  return (
    <figure className={styles.demo} ref={box} aria-label="A recorded agent session: finding a texture on Fangorn and a paid call">
      <div className={styles.bar}><span /><span /><span /><em>agent · recorded on sepolia.fangorn.network</em></div>
      <div className={styles.log}>
        <p className={styles.prompt} key={run} style={{ '--n': PROMPT.length }}><span>{PROMPT}</span></p>
        {BEATS.slice(0, shown).map((b) => (
          <div key={`${run}-${b.at}`} className={styles.beat}>
            {b.priced && <p className={styles.aside}>A priced view:</p>}
            <p className={styles.call}>
              <span className={styles.arrow}>→</span> <b>{b.tool}</b> <span className={styles.where}>{b.where}</span>
              {b.args && <> <code>{b.args}</code></>}
              <span className={styles.ms}>{b.ms} ms</span>
            </p>
            {b.body}
          </div>
        ))}
      </div>
    </figure>
  );
}
