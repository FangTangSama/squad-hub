import { memo, type CSSProperties } from 'react'

const friends = [
  // fur, shadow, headset, cushion, avatar, stage, glint
  ['#fff8ed', '#dacce8', '#735ffc', '#a49dff', '#9585ff', '#3b3769', '#b2a9ff'],
  ['#ffa858', '#f1774a', '#4255aa', '#80cfff', '#ffbc77', '#333a74', '#90adff'],
  ['#ffddea', '#eda8d0', '#ab5ce3', '#ff91cf', '#ec88b4', '#603957', '#ffaad3'],
  ['#a5f3d0', '#68c9b8', '#28679d', '#59daf5', '#6bd7cb', '#254b56', '#74efdc'],
  ['#b1dfff', '#85a8de', '#375dbe', '#64e9fb', '#729bff', '#274268', '#86c9ff'],
  ['#e1c2ff', '#bb94fc', '#752dad', '#ffa3ea', '#a58aeb', '#483461', '#d6a0ff'],
  ['#fff4d5', '#f1c28c', '#217b86', '#8af5de', '#76b3ac', '#325352', '#a5e9d7'],
  ['#f6f5ff', '#b4bfe1', '#9f4166', '#fba193', '#e78591', '#673846', '#ff9691'],
]
export function theme(index: number) {
  const palette = friends[index % friends.length]
  return { '--avatar': palette[4], '--shade': palette[5], '--glint': palette[6] } as CSSProperties
}
const ink = '#201b44'
export const Face = memo(function Face({ index = 0 }: { index?: number }) {
  const n = index % friends.length
  const [fur, shadow, band, pad] = friends[n]
  const ears = ['cat', 'fox', 'bunny', 'frog', 'pup', 'cat', 'bear', 'panda'][n]
  return (
    <svg viewBox="0 0 128 128" width="128" height="128" className="face" aria-hidden>
      <g stroke={ink} strokeWidth="4.2" strokeLinejoin="round" strokeLinecap="round">
        <path d="M24 139Q27 93 63 93Q103 93 105 139" fill={band} />
        <path d="M44 106Q61 128 83 106" fill="none" stroke={pad} strokeWidth="6" />
        <path d="M17 68C17 9 108 1 111 68" fill="none" strokeWidth="13" />
        <path d="M17 68C17 9 108 1 111 68" fill="none" stroke={band} strokeWidth="6" />
        {[false, true].map((flip) => (
          <g key={String(flip)} transform={flip ? 'translate(128 0) scale(-1 1)' : ''}>
            {ears === 'bunny' ? (
              <>
                <path d="M35 51C2 3 35 -14 53 40Z" fill={fur} />
                <path d="M31 17Q34 29 44 40" stroke="#f893bb" strokeWidth="8" />
              </>
            ) : ears === 'cat' || ears === 'fox' ? (
              <>
                <path d="M22 62Q18 34 24 18Q27 10 55 38L44 65Z" fill={fur} />
                <path d="M28 44L29 25L43 39Z" stroke="none" fill="#ff9ba5" />
              </>
            ) : ears === 'pup' ? (
              <path d="M30 37 Q6 33 7 72 Q9 94 32 70L51 39Z" fill={shadow} />
            ) : (
              <circle cx="35" cy="38" r="16" fill={ears === 'panda' ? ink : fur} />
            )}
          </g>
        ))}
        <path d="M18 73Q17 35 62 33Q109 32 110 73C115 120 14 123 18 73Z" fill={shadow} />
        <path d="M20 70Q23 35 63 35Q106 34 108 71C109 111 15 115 20 70Z" fill={fur} stroke="none" />
        {ears === 'fox' && (
          <path d="M20 73Q40 68 62 83Q87 66 108 73C108 113 21 115 20 73" fill="#fff0d7" stroke="none" />
        )}
        {ears === 'cat' && (
          <path d="M51 37l4 7M62 36l1 10M74 37l-2 7" stroke={shadow} strokeWidth="4.5" />
        )}
        {ears === 'pup' && (
          <ellipse
            fill={shadow}
            stroke="none"
            cx="44"
            cy="67"
            rx="15"
            ry="19"
            transform="rotate(19 44 67)"
          />
        )}
        {[false, true].map((flip) => (
          <g key={String(flip)} transform={flip ? 'translate(128 0) scale(-1 1)' : ''}>
            <ellipse cx="33" cy="81" rx="8.5" ry="4.7" fill="#fa8e9c" opacity=".85" stroke="none" />
            {ears === 'panda' && <ellipse cx="45" cy="68" rx="13" ry="15" fill={ink} />}
            <g className="eyes">
              {n === 1 || n === 6 ? (
                <path d="M37 70q7 -12 15 -1" strokeWidth="5" fill="none" />
              ) : (
                <>
                  <ellipse cx="45" cy="68" rx="5.6" ry="8.3" fill={ink} stroke="none" />
                  <circle cx="44" cy="65" r={n === 7 ? 4 : 2.1} fill="white" stroke="none" />
                </>
              )}
            </g>
            <rect x="7" y="54" width="19" height="34" rx="8" fill={band} />
            <rect x="9" y="59" width="8" height="23" rx="4" fill={pad} stroke="none" />
          </g>
        ))}
        {n === 0 || n === 3 || n === 5 ? (
          <path d="M54 80q5 8 10 0q5 8 10 0" strokeWidth="3.6" fill="none" />
        ) : (
          <path d="M55 79Q63 81 73 79Q71 92 64 92Q57 92 55 79Z" fill="#fc8893" strokeWidth="3.5" />
        )}
        {(ears === 'cat' || ears === 'fox') && (
          <path d="M60 73L68 73 64 77Z" strokeWidth="2" fill={ink} />
        )}
        <path d="M108 85Q108 99 89 99" fill="none" />
        <rect x="75" y="94" width="17" height="10" rx="5" strokeWidth="3.5" fill={band} />
      </g>
    </svg>
  )
})

// The SquadHub mark drawn inline so every theme can recolour it.
export function Mark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={'mark ' + className} aria-hidden>
      <rect width="512" height="512" rx="152" style={{ fill: 'var(--mark-bg)' }} />
      <path
        d="M81 234C81 130 148 94 256 94C364 94 431 130 431 234C431 339 367 377 256 377H239L157 426Q144 432 146 414L153 360Q81 336 81 234"
        style={{ fill: 'var(--mark-fg)' }}
      />
      <path
        d="M156 213V256M206 181V288M256 149V315M306 181V288M356 213V256"
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
        strokeWidth="31"
        style={{ stroke: 'var(--mark-bars)' }}
      />
    </svg>
  )
}

export function Avatar({ index, online, src }: { index: number; online?: boolean; src?: string }) {
  return (
    <span className="avatar" style={theme(index)}>
      {src ? <img className="customAvatar" src={src} alt="" /> : <Face index={index} />}
      {online !== undefined && <i className={online ? 'online' : ''} />}
    </span>
  )
}

function Star({ x, y, r, color = '#fff9ca' }: { x: number; y: number; r: number; color?: string }) {
  return (
    <path
      transform={'translate(' + x + ' ' + y + ') scale(' + r / 10 + ')'}
      fill={color}
      d="M0 -12C1 -3 3 -2 10 0C3 1 1 4 0 12C-2 4 -2 2 -10 0C-2 -2 -2 -3 0 -12"
    />
  )
}

export const Stars = memo(function Stars() {
  return (
    <svg className="stars" aria-hidden width="100%" height="100%">
      {Array.from({ length: 110 }, (_, n) => (
        <circle
          key={n}
          cx={((n * 23.57) % 100) + '%'}
          cy={(((n + 33) * (n + 13) * 3.63) % 100) + '%'}
          r={n % 11 ? 1 : 1.8}
          fill="#e2eaff"
          opacity={(n % 4) * 0.12 + 0.26}
        />
      ))}
    </svg>
  )
})

export function Planet() {
  return (
    <svg viewBox="0 0 180 130" className="planet" aria-hidden>
      <g transform="rotate(-22 91 65)">
        <ellipse cx="90" cy="65" rx="89" ry="15" fill="#adaeff" />
        <circle cx="90" cy="65" r="48" fill="#ebb1fd" />
        <path d="M51 37Q108 51 129 38Q138 48 138 63Q74 78 42 56Q44 44 51 37" fill="#c48eff" />
        <path d="M43 68L137 60A47 47 0 0 1 43 68" fill="#8c6ee9" />
        <path d="M1 65Q4 74 90 72T179 65Q165 84 90 82T1 65" fill="#d4e5ff" />
        <path
          d="M67 94Q94 104 118 90"
          fill="none"
          stroke="#b285fa"
          strokeWidth="6"
          strokeLinecap="round"
        />
      </g>
      <Star x={21} y={33} r={9} />
      <Star x={149} y={21} r={6} />
    </svg>
  )
}
function MoonCat() {
  return (
    <svg viewBox="0 0 370 400" className="moonCat" aria-hidden>
      <g transform="rotate(-15 186 217)">
        <ellipse cx="177" cy="261" rx="116" ry="97" fill="#8182ea" />
        <ellipse cx="168" cy="249" rx="108" ry="88" fill="#a7b2ff" />
        <ellipse cx="168" cy="240" rx="104" ry="79" fill="#c7d5ff" />
        <g fill="#909ff1">
          <ellipse cx="99" cy="251" rx="23" ry="11" />
          <ellipse cx="124" cy="277" rx="9" ry="5" />
          <ellipse cx="214" cy="291" rx="24" ry="10" />
          <ellipse cx="86" cy="209" rx="8" ry="4" />
        </g>
        <path
          d="M13 266Q70 313 280 264Q330 250 321 236"
          stroke="#6dd4ff"
          strokeWidth="4"
          fill="none"
          opacity=".8"
        />
      </g>
      <g className="pilot">
        <path
          d="M148 203Q65 240 62 176Q60 150 42 169Q31 207 72 230Q100 245 155 231"
          fill="#e9e6ff"
          stroke={ink}
          strokeWidth="7"
          strokeLinecap="round"
        />
        <g transform="translate(67 5) rotate(6 102 134) scale(1.63)">
          <Face />
        </g>
        <g stroke={ink} strokeWidth="6" strokeLinejoin="round">
          <path
            d="M125 205Q113 190 132 182Q164 171 208 188L235 228Q212 249 159 238Q129 234 125 205"
            fill="#7965dc"
          />
          <path d="M166 179Q155 210 181 218L237 211L235 177Z" fill="#b6baff" />
          <ellipse cx="159" cy="224" rx="22" ry="25" fill="#fdf4ff" />
          <ellipse cx="244" cy="216" rx="21" ry="25" fill="#fdf4ff" />
          <path
            d="M158 198Q166 172 183 175L238 183Q257 186 255 220Q250 237 229 211L189 206Q153 225 158 198"
            fill="#35316e"
          />
          <ellipse cx="151" cy="190" rx="18" ry="17" fill="#fff7ed" />
          <circle cx="258" cy="198" r="15" fill="#fff7ed" />
        </g>
        <path d="M187 184v13m-7 -7h14" stroke="#afbeff" strokeWidth="5" strokeLinecap="round" />
        <circle cx="226" cy="196" r="5" fill="#fc89b5" />
        <circle cx="236" cy="189" r="4" fill="#7df2de" />
      </g>
      <g transform="rotate(-12 80 100)" stroke="#fdd982" fill="#fdd982" strokeWidth="5">
        <path d="M41 118V90L61 94V114" fill="none" />
        <ellipse cx="35" cy="118" rx="6" ry="4" />
        <ellipse cx="56" cy="114" rx="6" ry="4" />
      </g>
      <Star x={287} y={70} r={15} />
      <Star x={40} y={243} r={6} />
      <Star x={293} y={268} r={12} />
    </svg>
  )
}
function Ship() {
  return (
    <svg viewBox="0 0 330 300" className="ship" aria-hidden>
      <Star x={49} y={72} r={10} />
      <Star x={256} y={32} r={6} />
      <g className="pilot">
        <g transform="rotate(-13 164 167)">
          <path
            d="M63 169C44 22 263 13 262 172"
            fill="#68d7fd"
            fillOpacity=".62"
            stroke={ink}
            strokeWidth="6"
          />
          <g transform="translate(88 37) scale(1.15)">
            <Face index={2} />
          </g>
          <path
            d="M83 110Q85 91 109 77"
            stroke="#cdf9ff"
            strokeWidth="9"
            strokeLinecap="round"
            fill="none"
          />
          <ellipse cx="161" cy="193" rx="65" ry="46" fill="#5843ae" stroke={ink} strokeWidth="6" />
          <ellipse cx="161" cy="195" rx="43" ry="34" fill="#94a9ff" />
          <path
            d="M62 146Q156 182 262 146Q292 153 302 177Q286 223 171 222Q49 223 21 177Q25 157 62 146Z"
            fill="#908aff"
            stroke={ink}
            strokeWidth="6"
          />
          <path d="M28 171Q160 217 295 171Q292 202 174 203Q44 202 28 171Z" fill="#c8bbff" />
          {[58, 126, 196, 264].map((x, i) => (
            <circle
              key={i}
              cx={x}
              cy={i === 0 || i === 3 ? 178 : 191}
              r="10"
              stroke={ink}
              strokeWidth="4"
              fill={i % 2 ? '#ffdf8c' : '#60f4df'}
            />
          ))}
        </g>
        <path
          d="M105 250L118 231M155 270L164 248M213 261L217 245"
          strokeLinecap="round"
          stroke="#83eaff"
          strokeWidth="7"
        />
      </g>
      <Star x={276} y={214} r={11} />
    </svg>
  )
}
export const World = memo(function World() {
  return (
    <div className="world" aria-hidden>
      <Stars />
      <Planet />
      <svg className="hills" viewBox="0 0 1440 455" preserveAspectRatio="none">
        <path
          fill="#6469ec"
          d="M0 116Q60 111 120 205T320 227Q411 130 512 200T902 250Q1122 214 1214 132T1440 38V455H0"
        />
        <path
          fill="#414ac2"
          d="M0 132Q182 272 302 249C499 214 532 355 815 285S992 244 1167 209Q1314 193 1440 123V455H0"
        />
        <path
          fill="#313ba5"
          d="M0 220Q173 331 329 302T682 307Q879 317 1132 273Q1359 238 1440 221V455H0"
        />
        <path
          fill="#24267c"
          d="M0 256Q57 245 76 292C94 282 143 309 142 337Q222 305 257 362Q454 283 554 395L884 382Q967 302 1102 344Q1243 282 1309 300Q1349 220 1440 234V455H0"
        />
        <path
          fill="#1d205d"
          d="M0 321Q146 358 156 432Q203 371 339 421T671 417Q853 383 946 434Q1098 366 1199 421Q1225 316 1349 339L1440 319V455H0"
        />
        {Array.from({ length: 12 }, (_, i) => (
          <g
            key={i}
            transform={
              'translate(' +
              (i % 2 ? 1440 : 0) +
              ' 462) scale(' +
              (i % 2 ? -1 : 1) +
              ' 1) rotate(' +
              (i * 7 - 13) +
              ')'
            }
          >
            <path
              d={'M0 0Q-50 -90 0 -' + (80 + ((i * 47) % 165)) + 'Q52 -80 0 0'}
              fill={['#3744a3', '#30388b', '#121948', '#172054'][i % 4]}
            />
          </g>
        ))}
      </svg>
      <MoonCat />
      <Ship />
      <span className="comet" />
      <span className="comet other" />
    </div>
  )
})
