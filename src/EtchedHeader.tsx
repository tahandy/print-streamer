import type { ReactNode } from 'react';
import type { Widget } from './scene';

const visor = new URL('../branding/crown-hydra/visor/visor.svg', import.meta.url).href;

export function EtchedHeader({widget, children}: {widget: Widget; children: ReactNode}) {
  const {w, h} = widget;
  const logoWidth = Math.min(w * .31, h * .94 * 302 / 200);
  const labelX = logoWidth + Math.min(w * .025, h * .12);
  const railEnd = w - Math.min(w * .012, h * .06);
  const step = Math.min((railEnd - labelX) * .06, h * .1);
  const bend = labelX + (railEnd - labelX) * .45;
  return <>
    <svg className="etched-header-art" aria-hidden="true" viewBox={`0 0 ${w} ${h}`}>
      <image className="etched-header-logo" href={visor} width={logoWidth} height={logoWidth * 200 / 302}
        y={(h - logoWidth * 200 / 302) / 2}/>
      {['#86fa24', '#68706a'].map((color, i) => {
        const y = h * (.74 + i * .065);
        return <g key={color} fill={color}>
          <path d={`M ${labelX} ${y} H ${bend} l ${step} ${-step} H ${railEnd}`}
            fill="none" stroke={color} strokeWidth={Math.min(w * .003, h * .013)}/>
          <circle cx={railEnd} cy={y - step} r={Math.min(w * .004, h * .019)}/>
        </g>;
      })}
    </svg>
    <div className="etched-header-title" style={{left: labelX, fontSize: Math.min(widget.fontSize, h * .33)}}>
      {children}
    </div>
  </>;
}
