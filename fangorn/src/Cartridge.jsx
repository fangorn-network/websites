import styles from './Cartridge.module.css';

export function Slot() {
  return (
    <>
      {/* Back half of the top face and the slot hole sit behind the cartridge. */}
      <path d="M58 150 h204 l6 16 h-216z" className={styles.top} />
      <rect x="84" y="158" width="152" height="10" rx="2" className={styles.slot} />
    </>
  );
}

export function GameCart({ name, subtitle, children, offset }) {
  return (
    <g transform={offset}>
      <path d="M92 32 q0-14 14-14 h108 q14 0 14 14 v128 h-136z" className={styles.shell} />
      <path d="M104 160 h112 v16 h-112z" className={styles.tab} />
      {Array.from({ length: 17 }, (_, i) => (
        <line key={i} x1={109 + i * 6.3} y1="163" x2={109 + i * 6.3} y2="174" className={styles.pin} />
      ))}
      <rect x="106" y="34" width="108" height="78" rx="4" className={styles.label} />
      <text x="116" y="54" className={styles.labelTag}>MCP</text>
      <text x="116" y="80" className={styles.labelName}>{name}</text>
      <text x="116" y="102" className={styles.labelSub}>
        {subtitle}
      </text>
      {children}
      {[126, 134, 142, 150].map((y) => (
        <line key={y} x1="120" y1={y} x2="200" y2={y} className={styles.grip} />
      ))}
    </g>

  );
}

export function ConsoleFace({ name = 'FANGORN' }) {
  return (
    <>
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
      <text x="160" y="214" textAnchor="middle" className={styles.consoleText}>{name}</text>
      {[196, 202, 208, 214].map((x) => (
        <line key={x} x1={x} y1="200" x2={x} y2="220" className={styles.vent} />
      ))}
      <circle cx="252" cy="208" r="4" className={styles.led} />
      <text x="252" y="228" textAnchor="middle" className={styles.consoleSmall}>PWR</text>
      <rect x="58" y="238" width="24" height="5" rx="2" className={styles.foot} />
      <rect x="238" y="238" width="24" height="5" rx="2" className={styles.foot} />
    </>
  );
}
