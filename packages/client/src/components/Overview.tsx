import { EmptyState } from './ui'

export function Overview() {
  const tips = [
    ['📄 Documents', 'Start from plain text, markdown, a checklist, an outline or a table, or from a template, then make it yours.'],
    ['↻ Schedules', 'A schedule field repeats on a pattern. Tick an occurrence off and the next one appears under Upcoming.'],
    ['🔗 Links', 'Relate records to each other, or paste another document’s address to link to it.'],
  ]

  return (
    <div className="overview">
      <EmptyState
        title="Pick something from the sidebar"
        hint="Or press + beside a collection to create a document."
      />
      <ul className="overview__tips">
        {tips.map(([title, body]) => (
          <li key={title}>
            <strong>{title}</strong>
            <span>{body}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
