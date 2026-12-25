import { Combobox } from '@/components/ui/combobox'
import { ArrowUpIcon, FileTextIcon, PinIcon, XIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { SettingsCollapsible } from '@/components/ui/settings-collapsible'
import { SettingsSwitch } from '@/components/ui/settings-field'
import { useAccountId } from '@/hooks/account-scope'
import { normalizeReasoningEffort } from '@/hooks/chat/model-settings'
import { useModels } from '@/hooks/chat/models'
import { useSettings } from '@/hooks/chat/settings'
import { readRewordSettings, type RewordSettings } from '@/lib/chat/reword-store'
import { createAccountLocalStorage } from '@/lib/local-storage-store'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { WritingReport } from '@cv/core/document-writing'
import { useMutation } from 'convex/react'
import { useState, useSyncExternalStore } from 'react'
import { WritingControls } from '../chat/messages/reword/reword-popover'
import type { Details, Page, PageId } from './types'

type Preference = Partial<RewordSettings>
const preferences = createAccountLocalStorage<Record<string, Preference>>(
  'document-writing',
)
const maximum = { before: 'full', after: 'full', includeFullMessage: false } as const

export function useWritingSettings(current: Page, pages: Page[]) {
  const user = useAccountId()
  const { models, isLoading } = useModels()
  const defaults = useSettings()
  const store = preferences(user)
  const saved = useSyncExternalStore(store.subscribe, store.get)
  const [draft, setDraft] = useState<Preference>()
  const read = (id: PageId) => saved[id] ?? readRewordSettings(user, 'document:' + id)
  const own = draft ?? read(current._id)
  let inherited: Preference = {}
  let parent = current.parentId
  while (parent) {
    inherited = { ...read(parent), ...inherited }
    parent = pages.find(p => p._id === parent)?.parentId
  }
  const value = { ...inherited, ...own }
  const modelId = value.modelId || defaults?.recentModel || models[0]?.id || ''
  const model = models.find(item => item.id === modelId)
  const effort = normalizeReasoningEffort(value.effort, model?.reasoning)
  function save(next: Preference) {
    store.set({ [current._id]: next })
    setDraft(undefined)
  }
  function update(patch: Preference, commit = true) {
    const next = { ...own, ...patch }
    if (commit) save(next)
    else setDraft(next)
  }
  const settings = {
    modelId,
    model,
    effort,
    context: value.context ?? maximum,
    canPickModel: true,
    canPickEffort: true,
    update,
    pickModel: (modelId: string) => update({ modelId, effort: undefined }),
  }
  const [last, setLast] = useState<
    { report: WritingReport; modelId: string; user: string }
  >()
  const report = last?.modelId === modelId && last.user === user ? last.report : undefined
  return {
    settings,
    isLoading,
    user,
    pages,
    report,
    record: (report: WritingReport) => setLast({ report, modelId, user }),
    reset: () => save({}),
    overridden: !!own && Object.keys(own).length > 0,
  }
}

export type WritingPreferences = ReturnType<typeof useWritingSettings>

function Inspector({ report, pages }: WritingPreferences) {
  if (!report) {
    return null
  }
  const number = (n?: number) => n?.toLocaleString() ?? 'Not reported'
  const metrics = [
    ['Model window', number(report.window)],
    ['Guidelines', number(report.instructions)],
    ['Pinned references', number(report.references)],
    ['Previous chapters', number(report.chapters)],
    ['Manuscript', number(report.manuscript)],
    ['Writing request', number(report.operation)],
    [
      report.estimatedOutput ? 'Estimated output reserve' : 'Reserved output',
      number(report.output),
    ],
    ['Reusable prefix estimate', number(report.prefix)],
    [
      'Rollover',
      report.headroom === undefined ? 'Inactive' : number(report.headroom) + ' left',
    ],
    ['Reported input', number(report.inputTokens)],
    ['Reported output', number(report.outputTokens)],
    ['Reported cache reads', number(report.cache?.readTokens)],
  ]
  const names = pages.filter(p => report.sources.includes(p._id) && !p.archived)
  return (
    <SettingsCollapsible
      variant='compact'
      label={'Last generation · ' + report.attempts
        + (report.attempts === 1 ? ' request' : ' requests')}
      contentClassName='space-y-2 px-3 pt-0 pb-3 text-xs'
    >
      <dl className='space-y-1.5 tabular-nums'>
        {metrics.map(([label, count]) => (
          <div key={label} className='flex justify-between gap-2'>
            <dt className='text-muted-foreground'>{label}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      <p className='text-muted-foreground mt-2 text-xs'>
        Token counts are estimates unless reported by the provider.
      </p>
      {names.length > 0 && <p>Included {names.map(p => p.title).join(', ')}</p>}
      {report.truncated && <p>Some context was trimmed to fit.</p>}
      {report.unavailable && <p>Some references were unavailable.</p>}
    </SettingsCollapsible>
  )
}

export function PersonalSettings({ writing }: { writing: WritingPreferences }) {
  return (
    <div className='space-y-3 text-sm'>
      <WritingControls settings={writing.settings} document />
      <p className='text-muted-foreground text-xs'>
        {writing.settings.context.before === 'full'
            && writing.settings.context.after === 'full'
          ? 'Maximum context. The full manuscript is included when it fits.'
          : 'Custom context limits apply to this page.'}
      </p>
      {writing.overridden
        ? (
          <RippleButton size='sm' variant='stealth' onClick={writing.reset}>
            Reset to inherited
          </RippleButton>
        )
        : (
          <p className='text-muted-foreground text-xs'>
            Using inherited settings or your account defaults.
          </p>
        )}
      <Inspector {...writing} />
    </div>
  )
}

type ReferenceProps = { data: Details; current: Page; pages: Page[] }
export function ReferenceSettings({ data, current, pages }: ReferenceProps) {
  const update = useMutation(api.documents.references)
  const config = data.writing
  if (!config) return null
  const { local, pins } = config
  const available = pages.filter(p =>
    !p.archived && p._id !== current._id && !pins.includes(p._id)
  )
  function save(patch: Partial<typeof local>) {
    void update({ documentId: current._id, ...local, ...patch })
      .catch(error => toastError(error, 'Could not update writing context'))
  }
  function move(index: number) {
    const next = local.pins.slice()
    next.splice(index - 1, 0, ...next.splice(index, 1))
    save({ pins: next })
  }
  return (
    <section className='space-y-2 border-t pt-4 text-sm'>
      <h3 className='font-medium'>Reference pages</h3>
      {pins.map(id => {
        const index = local.pins.indexOf(id)
        return (
          <div key={id} className='flex items-center gap-2 px-1'>
            <FileTextIcon className='text-muted-foreground size-4' />
            <span className='flex-1 truncate'>
              {pages.find(page => page._id === id)?.title}
            </span>
            {index < 0 && (
              <span className='text-muted-foreground text-xs'>Inherited</span>
            )}
            {current.owned && index > 0 && (
              <RippleButton
                size='icon-sm'
                variant='stealth'
                aria-label='Move reference up'
                onClick={() => move(index)}
              >
                <ArrowUpIcon />
              </RippleButton>
            )}
            {current.owned && index >= 0 && (
              <RippleButton
                size='icon-sm'
                variant='stealth'
                aria-label='Remove reference'
                onClick={() => save({ pins: local.pins.filter(pin => pin !== id) })}
              >
                <XIcon />
              </RippleButton>
            )}
          </div>
        )
      })}
      {config.unavailable && <p>Some references are unavailable.</p>}
      {current.owned
        ? (
          <>
            <Combobox
              onValueChange={value => {
                const page = available.find(p => p._id === value)
                if (page) save({ pins: [...local.pins, page._id] })
              }}
            >
              <Combobox.Trigger aria-label='Add reference' size='sm'>
                <PinIcon />
                <Combobox.DisplayValue placeholder='Add reference…' />
              </Combobox.Trigger>
              <Combobox.Content label='Reference pages'>
                <Combobox.Search placeholder='Search pages…' />
                <Combobox.List>
                  <Combobox.Empty>No matching pages</Combobox.Empty>
                  {available.map(page => (
                    <Combobox.Item
                      key={page._id}
                      value={page._id}
                      searchText={page.title}
                    >
                      {page.title}
                    </Combobox.Item>
                  ))}
                </Combobox.List>
              </Combobox.Content>
            </Combobox>
            <SettingsSwitch
              label='Inherit parent references'
              reserveActionSpace={false}
              size='xs'
              checked={local.inherit}
              onCheckedChange={inherit => save({ inherit })}
            />
            <SettingsSwitch
              label='Include previous chapters'
              reserveActionSpace={false}
              size='xs'
              checked={config.previous}
              onCheckedChange={previous => save({ previous })}
            />
            {local.previous !== undefined && (
              <RippleButton
                size='sm'
                variant='stealth'
                onClick={() => save({ previous: undefined })}
              >
                Inherit chapter setting
              </RippleButton>
            )}
          </>
        )
        : config.previous && <p>Includes previous chapters</p>}
    </section>
  )
}
