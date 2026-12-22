export function SkillIcon({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" fill="currentColor" className={className}>
      <rect width="5.25" height="5.25" rx="1.15" />
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="7.5" y=".75" width="3.75" height="3.75" rx=".6" />
        <rect x=".75" y="7.5" width="3.75" height="3.75" rx=".6" />
      </g>
      <rect x="6.75" y="6.75" width="5.25" height="5.25" rx="1.15" />
    </svg>
  )
}
