import { GridIcon, ListIcon, PanelLeftIcon, PlusIcon, SearchIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { RippleButton } from '@/components/ui/ripple-button'
import { ToggleGroup } from '@/components/ui/toggle-group'
import { type ReactNode, useState } from 'react'
import { Link } from 'wouter'
import { PageStatusDot } from './activity'
import { useMedia } from './media'
import { PageIcon, useCreatePage } from './page-basics'
import { PageMenu } from './page-menu'
import { matchesPage } from './page-tree-model'
import { type Page, pagePath, type View } from './types'

function relative(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 120) return '1 hour ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' hours ago'
  if (minutes < 2880) return 'Yesterday'
  if (minutes < 10080) return Math.floor(minutes / 1440) + ' days ago'
  return new Date(time).toLocaleDateString()
}

type PageLinkProps = { page: Page; className: string; children: ReactNode }

function PageLink({ page, className, children }: PageLinkProps) {
  if (page.archived) return <div className={className}>{children}</div>
  return <Link href={pagePath(page._id)} className={className}>{children}</Link>
}

function Preview({ page, parent }: { page: Page; parent?: Page }) {
  const cover = useMedia(page._id, page.cover ?? '')
  return (
    <article className='doc-card'>
      <PageLink page={page} className='block'>
        {cover
          ? (
            <img
              className='aspect-[2/1] w-full object-cover'
              loading='lazy'
              src={cover}
              alt=''
            />
          )
          : (
            <div className='aspect-[2/1] overflow-hidden p-6 text-base leading-9'>
              {page.preview.split('\n').slice(0, 4).map((text, index) => (
                <div key={index} className='truncate'>
                  {/^\[[ x]\]/i.test(text)
                    ? (
                      <>
                        <input
                          type='checkbox'
                          className='accent-primary pointer-events-none mr-4 size-5 align-middle'
                          tabIndex={-1}
                          checked={text[1] !== ' '}
                          readOnly
                        />
                        <span className={text[1] === ' ' ? '' : 'line-through'}>
                          {text.slice(3)}
                        </span>
                      </>
                    )
                    : text}
                </div>
              ))}
            </div>
          )}
        <div className='border-t p-4 pr-11'>
          <h3 className='flex items-center gap-1.5 font-medium'>
            <span className='truncate'>
              {page.icon && page.icon + ' '}
              {page.title}
            </span>
            <PageStatusDot page={page} />
          </h3>
          <span className='text-muted-foreground text-sm'>
            {parent && parent.title + ' · '}
            {relative(page.updatedAt)}
          </span>
        </div>
      </PageLink>
      <div className='absolute right-3 bottom-5'>
        <PageMenu page={page} />
      </div>
    </article>
  )
}

type LibraryProps = { pages: Page[]; view: View; toggle: () => void }
export function Library({ pages, view, toggle }: LibraryProps) {
  const [query, setQuery] = useState('')
  const [grid, setGrid] = useState(false)
  const [sort, setSort] = useState<'new' | 'old' | 'name'>('new')
  const create = useCreatePage()
  const visible = pages.filter(page =>
    page.archived === (view === 'Archive') && (view !== 'Shared with me' || !page.owned)
  )
  const search = query.trim().toLowerCase()
  const matches = visible.filter(page => matchesPage(page, search))
  const recent = visible.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3)
  const rows = matches.filter(page =>
    !!query || !matches.some(p => p._id === page.parentId)
  ).sort((a, b) =>
    sort === 'name'
      ? a.title.localeCompare(b.title)
      : sort === 'new'
      ? b.updatedAt - a.updatedAt
      : a.updatedAt - b.updatedAt
  )
  return (
    <section className='min-w-0 flex-1 overflow-auto'>
      <div className='mx-auto max-w-6xl px-5 py-7 sm:px-9'>
        <div className='mb-5 flex items-center gap-2'>
          <RippleButton
            variant='stealth'
            size='icon-sm'
            aria-label='Toggle pages'
            onClick={toggle}
          >
            <PanelLeftIcon />
          </RippleButton>
          <h1 className='flex-1 text-2xl font-semibold sm:text-3xl'>
            {view === 'All documents' ? 'Documents' : view}
          </h1>
          <RippleButton onClick={() => void create()}>
            <PlusIcon /> New document
          </RippleButton>
        </div>
        <div className='flex items-center gap-3'>
          <div className='relative flex-1'>
            <SearchIcon className='absolute top-4 left-4 size-4' />
            <Input
              type='search'
              value={query}
              onChange={e => setQuery(e.target.value)}
              className='h-12 rounded-xl bg-transparent pl-12'
              placeholder='Search documents'
            />
          </div>
          <ToggleGroup
            aria-label='Document layout'
            value={[grid ? 'grid' : 'list']}
            onValueChange={([layout]) => {
              if (layout) setGrid(layout === 'grid')
            }}
          >
            <ToggleGroup.Item
              aria-label='List view'
              value='list'
              pressedVariant='surface'
            >
              <ListIcon />
            </ToggleGroup.Item>
            <ToggleGroup.Item
              aria-label='Grid view'
              value='grid'
              pressedVariant='surface'
            >
              <GridIcon />
            </ToggleGroup.Item>
          </ToggleGroup>
        </div>
        {!query && view !== 'Archive' && recent.length > 0 && (
          <>
            <h2 className='mt-8 mb-4 text-xl font-semibold'>Recent</h2>
            <div className='grid gap-4 sm:grid-cols-3'>
              {recent.map(page => (
                <Preview
                  key={page._id}
                  page={page}
                  parent={pages.find(p => p._id === page.parentId)}
                />
              ))}
            </div>
          </>
        )}
        <h2 className='mt-9 mb-4 text-xl font-semibold'>{query ? 'Results' : view}</h2>
        {grid
          ? (
            <div className='grid gap-4 sm:grid-cols-3'>
              {rows.map(page => <Preview key={page._id} page={page} />)}
            </div>
          )
          : (
            <div>
              <div className='doc-list-row text-muted-foreground text-sm'>
                <button onClick={() => setSort('name')}>Name</button>
                <button onClick={() => setSort(sort === 'new' ? 'old' : 'new')}>
                  Last edited {sort === 'new' ? '↓' : '↑'}
                </button>
              </div>
              {rows.map(page => (
                <div key={page._id} className='doc-list-row'>
                  <PageLink page={page} className='flex min-w-0 items-center gap-3'>
                    <PageIcon
                      page={page}
                      parent={pages.some(p => p.parentId === page._id)}
                    />
                    <span className='truncate'>{page.title}</span>
                    <PageStatusDot page={page} />
                  </PageLink>
                  <span className='text-muted-foreground text-sm'>
                    {relative(page.updatedAt)}
                  </span>
                  <PageMenu page={page} />
                </div>
              ))}
            </div>
          )}
        {!rows.length && (
          <p className='text-muted-foreground py-8'>No documents here yet.</p>
        )}
      </div>
    </section>
  )
}
