import geminiLogo from '@/assets/model-brands/gemini.svg'
import minimaxLogo from '@/assets/model-brands/minimax.svg'
import nvidiaLogo from '@/assets/model-brands/nvidia.svg'
import zaiLogo from '@/assets/model-brands/zai.svg'
import { ChatGptIcon, ClaudeIcon, CpuIcon, DeepseekIcon, type IconComponent, KimiAiIcon, QwenIcon } from '@/components/ui/icons'
import { type ModelBrand, modelBrand } from '@/lib/chat/model-brand'
import { cn } from '@/lib/utils'

type BrandIcon = { Icon: IconComponent; color: string } | {
  asset: string
  color?: string
}

const brandIcons: Record<ModelBrand, BrandIcon> = {
  openai: { Icon: ChatGptIcon, color: 'text-foreground' },
  anthropic: { Icon: ClaudeIcon, color: 'text-[#a6472c] dark:text-[#e38869]' },
  deepseek: { Icon: DeepseekIcon, color: 'text-[#375aca] dark:text-[#7197ff]' },
  qwen: { Icon: QwenIcon, color: 'text-[#6641c0] dark:text-[#ae91ff]' },
  moonshot: { Icon: KimiAiIcon, color: 'text-foreground' },
  gemini: { asset: geminiLogo },
  nvidia: { asset: nvidiaLogo, color: 'text-[#4d7300] dark:text-[#8bc63f]' },
  zai: { asset: zaiLogo, color: 'text-foreground' },
  minimax: { asset: minimaxLogo, color: 'text-[#b32661] dark:text-[#fa74a5]' },
}

export function PickerModelIcon({ id, label }: { id?: string; label?: string }) {
  const brand = id && modelBrand(id, label)
  const size = 'size-8 shrink-0'
  if (!brand) return <CpuIcon className={size} />
  const icon = brandIcons[brand]
  if ('Icon' in icon) {
    return <icon.Icon className={cn(size, icon.color)} data-model-brand={brand} />
  }
  if (!icon.color) {
    return <img src={icon.asset} alt='' className={size} data-model-brand={brand} />
  }
  return (
    <span
      aria-hidden
      className={cn('bg-current', size, icon.color)}
      data-model-brand={brand}
      style={{ mask: `url("${icon.asset}") center / contain no-repeat` }}
    />
  )
}
