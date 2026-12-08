import { NUMBER_PRESETS, NUMBER_STYLES, type LevelNumber, type NumberStyle, type Numbering } from '../lib/numbering'

const STYLE_NAMES: Record<NumberStyle, string> = { '1': '1, 2, 3', A: 'A, B, C', a: 'a, b, c', I: 'I, II, III', i: 'i, ii, iii', none: 'No number' }

/** How records are numbered where they are listed as a table: a preset, or a style picked for each depth. */
export function NumberingForm({ value: levels, onChange: save }: { value: Numbering | undefined; onChange: (numbering: Numbering | undefined) => void }) {
  const preset = levels ? (NUMBER_PRESETS.find((each) => JSON.stringify(each.levels) === JSON.stringify(levels))?.key ?? 'own') : ''
  const replace = (at: number, patch: Partial<LevelNumber>) => {
    const next = { ...levels![at]!, ...patch }
    save(levels!.map((each, index) => (index === at ? { style: next.style, ...(next.joined ? { joined: true as const } : {}) } : each)))
  }
  return (
    <div className="level numbering">
      <label>
        Number the records
        <select
          value={preset}
          onChange={(event) => {
            const picked = NUMBER_PRESETS.find((each) => each.key === event.target.value)
            if (picked) save(picked.levels)
            else if (event.target.value === '') save(undefined)
          }}
        >
          <option value="">No numbers</option>
          {NUMBER_PRESETS.map((each) => (
            <option key={each.key} value={each.key}>
              {each.label}
            </option>
          ))}
          {preset === 'own' && <option value="own">Your own</option>}
        </select>
      </label>
      {levels && (
        <>
          {levels.map((each, at) => (
            <div key={at} className="numbering__level">
              <span>{at === levels.length - 1 && at > 0 ? `Level ${at + 1} and deeper` : levels.length === 1 ? 'Every level' : `Level ${at + 1}`}</span>
              <select aria-label={`Style of level ${at + 1}`} value={each.style} onChange={(event) => replace(at, { style: NUMBER_STYLES.find((style) => style === event.target.value) ?? '1' })}>
                {NUMBER_STYLES.map((style) => (
                  <option key={style} value={style}>
                    {STYLE_NAMES[style]}
                  </option>
                ))}
              </select>
              <label title="Put the number of the record above before it, as in 1.2.3">
                <input type="checkbox" checked={each.joined === true} onChange={(event) => replace(at, { joined: event.target.checked })} /> After the one above
              </label>
              {at === levels.length - 1 && at > 0 && (
                <button type="button" className="shape__tool" onClick={() => save(levels.slice(0, -1))}>
                  Remove
                </button>
              )}
            </div>
          ))}
          <button type="button" className="shape__tool numbering__add" onClick={() => save([...levels, levels[levels.length - 1]!])}>
            + Style the next level
          </button>
        </>
      )}
    </div>
  )
}
