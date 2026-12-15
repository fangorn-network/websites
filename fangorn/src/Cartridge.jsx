// The console: every view is a cartridge your agent plugs in. The cartridges are live views from the registry (the
// ones whose app answers `gist`); the screen shows the tools it exposes and what its gist says it holds. A registry
// with no such views yet (mainnet, early on) shows its listed repos instead: carded ones first, `me` repos left out.
// ponytail: SVG + CSS keyframes, one 4.5s loop; keying the rig on `n` restarts everything together, and each loop's
// end (animationiteration: ejected) moves to the next cartridge.
import { useLayoutEffect, useRef, useState } from 'react';
import { repoHref, useListings } from './account';
import styles from './Cartridge.module.css';

const TOOLS = ['search', 'gist', 'get', 'repos'];
const PLACEHOLDER = { repo: 'your-data', placeholder: true };

// The label's name area, in SVG units: x 116 to 206 inside the 108-wide label.
const NAME_WIDTH = 90, NAME_MAX = 17, NAME_MIN = 10;
let ctx;
/** The name at the largest size from NAME_MAX down to NAME_MIN that fits; past that, cut with an ellipsis. */
function fitName(name, family) {
  ctx ??= document.createElement('canvas').getContext('2d');
  const width = (text, size) => { ctx.font = `600 ${size}px ${family}`; return ctx.measureText(text).width * 0.98; };
  const w = width(name, NAME_MAX);
  if (w <= NAME_WIDTH) return { text: name, size: NAME_MAX };
  const size = Math.max(NAME_MIN, Math.floor((NAME_MAX * NAME_WIDTH) / w * 10) / 10);
  let text = name;
  while (text.length > 1 && width(text === name ? text : `${text}…`, size) > NAME_WIDTH) text = text.slice(0, -1);
  return { text: text === name ? text : `${text.trimEnd()}…`, size };
}

function LabelName({ name, className }) {
  const ref = useRef(null);
  const [fit, setFit] = useState({ text: name, size: NAME_MAX });
  useLayoutEffect(() => { setFit(fitName(name, getComputedStyle(ref.current).fontFamily)); }, [name]);
  return (
    <text ref={ref} x="116" y="80" className={className} style={{ fontSize: fit.size }}>
      <title>{name}</title>{fit.text}
    </text>
  );
}

export default function Cartridge() {
  const listings = useListings();
  const [n, setN] = useState(0);
  const all = listings ? [...listings.values()].filter((l) => l.repo !== 'me') : [];
  const views = all.filter((l) => l.holds);
  const repos = [...all.filter((l) => l.card), ...all.filter((l) => !l.card)];
  const list = views.length ? views : repos.length ? repos : [PLACEHOLDER];
  const c = list[n % list.length], next = list[(n + 1) % list.length];
  const name = c.name || c.repo;
  const screen = (
    <>
      <div className={styles.idle}>insert cartridge<span className={styles.cursor}>_</span></div>
      <div className={styles.result}>
        {c.placeholder ? (
          <>
            <div className={styles.prompt}>&gt; create_app</div>
            <div className={styles.hit}>Your data goes here.</div>
          </>
        ) : !c.holds ? (
          <>
            <div className={styles.prompt}>&gt; read {c.repo}</div>
            <div className={styles.holds}>{c.description || `${c.publisher.slice(0, 6)}…${c.publisher.slice(-4)}`}</div>
          </>
        ) : (
          <>
            <div className={styles.prompt}>&gt; {c.repo}/mcp</div>
            <div className={styles.hit}>{TOOLS.join(' · ')}</div>
            <div className={styles.holds}>{c.holds}</div>
          </>
        )}
      </div>
    </>
  );

  return (
    <figure className={styles.cart}>
      <div className={styles.rig} key={n}>
        <button
          type="button"
          className={styles.cartBtn}
          onClick={() => setN((x) => x + 1)}
          aria-label={`${name} cartridge. Swap to ${next.name || next.repo}`}
        >
          <svg viewBox="0 -24 320 274" aria-hidden="true">
            {/* Back half of the top face and the slot hole sit behind the cartridge. */}
            <path d="M58 150 h204 l6 16 h-216z" className={styles.top} />
            <rect x="84" y="158" width="152" height="10" rx="2" className={styles.slot} />
            <g className={styles.cartBody} onAnimationIteration={() => setN((x) => x + 1)}>
              <path d="M92 32 q0-14 14-14 h108 q14 0 14 14 v128 h-136z" className={styles.shell} />
              <path d="M104 160 h112 v16 h-112z" className={styles.tab} />
              {Array.from({ length: 17 }, (_, i) => (
                <line key={i} x1={109 + i * 6.3} y1="163" x2={109 + i * 6.3} y2="174" className={styles.pin} />
              ))}
              <rect x="106" y="34" width="108" height="78" rx="4" className={styles.label} />
              <text x="116" y="54" className={styles.labelTag}>MCP</text>
              <LabelName name={name} className={styles.labelName} />
              <text x="116" y="102" className={styles.labelSub}>
                {c.records ? `${c.records.toLocaleString()} records` : 'fangorn'}
              </text>
              {[126, 134, 142, 150].map((y) => (
                <line key={y} x1="120" y1={y} x2="200" y2={y} className={styles.grip} />
              ))}
            </g>
            {/* Front half of the top face, then the front face, drawn over the cartridge. */}
            <path d="M52 166 h216 l8 18 h-232z" className={styles.topFront} />
            <line x1="84" y1="167" x2="236" y2="167" className={styles.slotLip} />
            <rect x="60" y="172" width="16" height="6" rx="3" className={styles.knob} />
            <circle cx="252" cy="175" r="4" className={styles.knob} />
            <rect x="44" y="184" width="232" height="54" rx="6" className={styles.console} />
            {[60, 84].map((x, i) => (
              <g key={x}>
                <rect x={x} y="202" width="18" height="14" rx="4" className={styles.port} />
                <line x1={x + 5} y1="209" x2={x + 13} y2="209" className={styles.portPins} />
                <text x={x + 9} y="228" textAnchor="middle" className={styles.consoleSmall}>{i + 1}</text>
              </g>
            ))}
            <text x="160" y="214" textAnchor="middle" className={styles.consoleText}>FANGORN</text>
            {[196, 202, 208, 214].map((x) => (
              <line key={x} x1={x} y1="200" x2={x} y2="220" className={styles.vent} />
            ))}
            <circle cx="252" cy="208" r="4" className={styles.led} />
            <text x="252" y="228" textAnchor="middle" className={styles.consoleSmall}>PWR</text>
            <rect x="58" y="238" width="24" height="5" rx="2" className={styles.foot} />
            <rect x="238" y="238" width="24" height="5" rx="2" className={styles.foot} />
          </svg>
        </button>
        {c.placeholder ? (
          <div className={styles.screen} aria-hidden="true">{screen}</div>
        ) : (
          <a className={`${styles.screen} ${styles.screenLink}`} href={repoHref(c.publisher, c.repo)} aria-label={`Open ${name}`}>
            {screen}
            <span className={styles.open}>open →</span>
          </a>
        )}
      </div>
      <figcaption className={styles.cartCaption}>Live from the registry. Click the cartridge to swap, the screen to open.</figcaption>
    </figure>
  );
}
