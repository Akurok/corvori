import { md } from '@/components/markdown'

export const CUSTOM_CSS_HELP = md`
  CSS rules to apply to messages.

  You can use [Material 3 roles](https://m3.material.io/styles/color/roles)
  as variables. They follow the same naming conventions, but in
  kebab-case. For example:

  - Primary: \`var(--primary)\`
  - On Secondary: \`var(--on-secondary)\`

  Additional selectors:

  - AI messages: \`.ai\`
  - User messages: \`.user\`
  - System messages: \`.sys\`
  - Quoted text: \`.quoted\`
  - File mentions: \`.mention\`
`
