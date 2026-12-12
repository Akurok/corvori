import { z } from 'zod'

export const visualizeInput = z.strictObject({
  title: z.string().min(1).max(120),
  html: z.string().min(1),
}).refine(({ title, html }) => Boolean(title.trim() && html.trim()), {
  message: 'Provide a nonempty title and HTML fragment.',
}).refine(input => new TextEncoder().encode(JSON.stringify(input)).length <= 64 * 1024, {
  message: 'Visualization input exceeds 64 KiB. Reduce the embedded markup or data.',
})
