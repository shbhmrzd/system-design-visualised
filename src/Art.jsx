import React from 'react'
import { Settings, CodeXml } from 'lucide-react'

function Grad({ name, colors, vertical = false }) {
  return (
    <linearGradient id={name} x2={vertical ? '0' : '1'} y2={vertical ? '1' : '0'}>
      {colors.map((color, i) => (
        <stop key={i} offset={i / (colors.length - 1)} stopColor={color} />
      ))}
    </linearGradient>
  )
}
function Appliance({ teal = false }) {
  const color = teal ? 'teal' : 'purple'
  return (
    <>
      <Grad
        name={color + 'Face'}
        colors={teal ? ['#68e4cc', '#23baac', '#0c9b94'] : ['#baa9ff', '#9270fe', '#714bed']}
      />
      <Grad name={color + 'Edge'} colors={teal ? ['#087f81', '#1fc7b2'] : ['#4625bd', '#815af7']} />
      <Grad
        name={color + 'Top'}
        colors={teal ? ['#c8fff1', '#62e2cd'] : ['#e3d8ff', '#ac94ff']}
        vertical
      />
      {(teal ? [0] : [44, 22, 0]).map((dy) => (
        <g key={dy} transform={`translate(0 ${dy})`}>
          <path
            d={
              teal
                ? 'M15 36 65 56 65 106Q62 106 59 104L18 83Q15 81 15 77Z'
                : 'M15 36 65 56 65 78Q62 78 59 76L18 55Q15 53 15 50Z'
            }
            fill={`url(#${color}Face)`}
          />
          <path
            d={
              teal
                ? 'M115 36 65 56 65 106Q68 106 71 104L112 83Q115 81 115 77Z'
                : 'M115 36 65 56 65 78Q68 78 71 76L112 55Q115 53 115 50Z'
            }
            fill={`url(#${color}Edge)`}
          />
          <path
            d="M18 32 59 11Q65 8 71 11L112 32Q119 36 112 40L71 61Q65 64 59 61L18 40Q11 36 18 32"
            fill={`url(#${color}Top)`}
            stroke={teal ? '#36cbb2' : '#9778ff'}
          />
          <path
            d="M16 38 59 61Q65 64 71 61L114 38"
            fill="none"
            stroke="white"
            strokeOpacity=".65"
            strokeWidth="1.6"
          />
          <g transform="matrix(1 .515 0 1 22 48)">
            {teal ? (
              <Settings x="2" y="5" width="33" height="33" stroke="white" strokeWidth="2.5" />
            ) : (
              <>
                <circle r="2.45" cx="3" cy="1" fill="white" />
                <circle r="2.45" cx="11" cy="1" fill="#efeaff" />
                <path d="M21 1h13" stroke="#5530c4" strokeWidth="3.3" strokeLinecap="round" />
              </>
            )}
          </g>
          <path
            d="M78 66 103 53"
            stroke={teal ? '#046466' : '#3213a2'}
            strokeOpacity=".58"
            strokeWidth="3"
            strokeLinecap="round"
          />
          {teal && (
            <path
              d="M78 74 103 61M78 82 103 69"
              stroke="#046466"
              strokeOpacity=".58"
              strokeWidth="3"
              strokeLinecap="round"
            />
          )}
        </g>
      ))}
      {!teal && (
        <CodeXml
          x="0"
          y="0"
          width="38"
          height="38"
          transform="matrix(.98 .5 -1 .51 65 17)"
          color="#6038da"
          strokeWidth="2.6"
        />
      )}
    </>
  )
}
function Database() {
  return (
    <>
      <Grad name="blue" colors={['#529fff', '#7cbcff', '#4194ff', '#206ce7', '#1551c4']} />
      <Grad name="sky" colors={['#c9eaff', '#7cbaff']} vertical />
      {[54, 27, 0].map((dy) => (
        <g key={dy} transform={`translate(0 ${dy})`}>
          <path d="M20 29V50A45 18 0 0 0 110 50V29Z" fill="url(#blue)" />
          <ellipse
            cx="65"
            cy="29"
            rx="45"
            ry="18"
            fill="url(#sky)"
            stroke="#529cff"
            strokeWidth="1.3"
          />
          <path
            d="M20.5 29A44.5 18 0 0 0 109.5 29"
            stroke="white"
            strokeOpacity=".7"
            strokeWidth="1.6"
            fill="none"
          />
          <circle cx="34" cy="52" r="2.5" fill="white" />
          <circle cx="42" cy="55.2" r="2.5" fill="#c2e4ff" />
        </g>
      ))}
      <ellipse
        cx="65"
        cy="28.5"
        rx="34"
        ry="11.8"
        stroke="white"
        strokeOpacity=".48"
        fill="#9ecfff"
      />
    </>
  )
}
function Workers({ frame }) {
  const count = frame?.workers?.length ?? 3
  const scale = count > 4 ? 0.34 : count === 4 ? 0.45 : count < 3 ? 0.55 : 0.53
  const locations =
    count === 3
      ? [
          [31, 0],
          [0, 49],
          [62, 49],
        ]
      : Array.from({ length: count }, (_, i) => {
          const cols = count === 1 ? 1 : count > 4 ? 3 : 2
          return [
            65 - cols * 65 * scale + (i % cols) * 130 * scale,
            (count <= 2 ? 24 : 6) + Math.floor(i / cols) * 54,
          ]
        })
  if (!count)
    return (
      <g opacity=".32" transform="translate(22 16) scale(.68)">
        <Appliance teal />
      </g>
    )

  return (
    <>
      <defs>
        <g id="cpu">
          <Appliance teal />
        </g>
      </defs>
      {locations.map(([x, y], i) => {
        const worker = frame?.workers?.[i]
        const active =
          worker &&
          (frame.packets ? !!worker.jobId : frame.from === worker.name || frame.to === worker.name)
        const offline = worker?.phase === 'Offline'
        return (
          <g key={x} transform={`translate(${x} ${y})`}>
            <use
              href="#cpu"
              transform={`scale(${scale})`}
              className={offline ? 'cpu-offline' : active ? 'cpu-active' : ''}
            />
            {worker && (
              <g transform={`translate(${65 * scale} ${36 * scale})`}>
                <circle
                  r="13"
                  fill={offline ? '#bd4147' : active ? '#6845e8' : '#0d756f'}
                  stroke="white"
                  strokeWidth="1.5"
                />
                <text y="6" fontSize="17" textAnchor="middle" fill="white" fontWeight="700">
                  {offline ? '×' : worker.name.split(' ')[1]}
                </text>
              </g>
            )}
          </g>
        )
      })}
    </>
  )
}
function Inbox() {
  return (
    <>
      <Grad name="orange" colors={['#ffb848', '#ff852a', '#f26a0b']} />
      <Grad name="gold" colors={['#ffe28a', '#ffae3d']} vertical />
      <Grad name="letter" colors={['#fffdf2', '#fff0c4']} vertical />
      <path d="M10 70 44 41H86L120 70V102Q120 113 109 113H21Q10 113 10 102Z" fill="url(#orange)" />
      <path d="M14 75 46 46H84L116 75V91H14Z" fill="#cb5515" />
      <g transform="rotate(-10 65 49)">
        <rect
          x="27"
          y="19"
          width="76"
          height="54"
          rx="7"
          fill="#ffc758"
          stroke="#ef8e23"
          strokeWidth="2"
        />
        <rect
          x="27"
          y="16"
          width="76"
          height="53"
          rx="6"
          fill="url(#letter)"
          stroke="#ffab29"
          strokeWidth="2.5"
        />
        <path d="M29 66 56 41H75L101 66" fill="none" stroke="#ffb63b" strokeWidth="2.5" />
        <path d="M28 20 59 47Q65 52 71 47L102 20" fill="#fffbea" stroke="#ff9d28" strokeWidth="3" />
      </g>
      <path
        d="M11 75Q11 70 17 70H41Q44 70 46 75L49 80Q51 84 56 84H74Q79 84 81 80L84 75Q86 70 89 70H113Q119 70 119 75V98Q119 107 109 107H21Q11 107 11 98Z"
        fill="url(#gold)"
        stroke="#ffb035"
        strokeWidth="1.8"
      />
      <path
        d="M14 72H42L48 82Q50 86 56 86H74Q80 86 82 82L88 72H116"
        fill="none"
        stroke="#ffeab0"
        strokeWidth="2.5"
      />
      <path d="M54 96H76" stroke="#db670d" strokeWidth="4" strokeLinecap="round" />
    </>
  )
}
function Parcel() {
  return (
    <g>
      <Grad name="boxTop" colors={['#ffddd8', '#ffaba6']} vertical />
      <Grad name="boxFront" colors={['#ff9289', '#f97275']} />
      <Grad name="boxSide" colors={['#cb4453', '#ed6670']} />
      <path d="M12 36 65 62V121L12 94Z" fill="url(#boxFront)" />
      <path d="M65 62 118 36V94L65 121Z" fill="url(#boxSide)" />
      <path d="M12 36 65 9 118 36 65 63Z" fill="url(#boxTop)" stroke="#f78383" />
      <path d="M33 25 46 18 99 46V68L86 75V52Z" fill="#fff1da" />
      <path d="M87 52 99 46V68L87 75Z" fill="#ffdbb6" />
      <g transform="matrix(1 .51 0 1 22 59)">
        <rect width="30" height="22" rx="2" fill="#fff" />
        <path d="M5 5h15M5 10h20M5 15h10" strokeWidth="2" stroke="#d2656b" />
      </g>
    </g>
  )
}
const art = {
  parcel: Parcel,
  api: () => <Appliance />,
  db: Database,
  pool: Workers,
  mail: Inbox,
  node: () => (
    <g transform="translate(0 7)">
      <Appliance teal />
    </g>
  ),
}
export function Illustration({ type, frame }) {
  const Shape = art[type]
  return (
    <svg className={'illustration ' + type} viewBox="0 0 130 130" aria-hidden="true">
      <Shape frame={frame} />
    </svg>
  )
}
