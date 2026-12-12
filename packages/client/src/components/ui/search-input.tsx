import { SearchIcon, XIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import type * as React from 'react'

import { InputGroup, type InputGroupProps } from './input-group'

export type SearchInputProps =
  & Omit<
    React.ComponentProps<'input'>,
    'className' | 'onChange' | 'type' | 'value' | 'variant' | 'size'
  >
  & {
    value: string
    onValueChange: (value: string) => void
    onSearch?: (value: string) => void
    clearLabel?: string
    searchLabel?: string
    className?: string
    inputClassName?: string
    variant?: InputGroupProps['variant']
  }

/** Renders a search field with a Material-style clear action and optional submit button. */
export function SearchInput({
  value,
  onValueChange,
  onSearch,
  clearLabel = 'Clear search',
  searchLabel = 'Search',
  className,
  inputClassName,
  variant = 'default',
  disabled,
  onKeyDown,
  ...props
}: SearchInputProps) {
  const trimmed = value.trim()
  const showClear = Boolean(value) && !disabled
  const showAddon = showClear || Boolean(onSearch)

  function submit() {
    if (disabled || !trimmed) return
    onSearch?.(trimmed)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event)
    const isEnter = event.key === 'Enter' && !event.nativeEvent.isComposing
    if (event.defaultPrevented || !onSearch || !isEnter) return
    event.preventDefault()
    submit()
  }

  return (
    <InputGroup className={className} variant={variant} disabled={disabled}>
      <InputGroup.Input
        {...props}
        type='search'
        disabled={disabled}
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
        className={cn(
          'pl-4 [&::-webkit-search-cancel-button]:hidden',
          inputClassName,
        )}
      />
      {showAddon && (
        <SearchInputActions
          showClear={showClear}
          clearLabel={clearLabel}
          onClear={() => onValueChange('')}
          showSearch={Boolean(onSearch)}
          searchLabel={searchLabel}
          searchDisabled={disabled || !trimmed}
          onSearch={submit}
        />
      )}
    </InputGroup>
  )
}

type SearchInputActionsProps = {
  showClear: boolean
  clearLabel: string
  onClear: () => void
  showSearch: boolean
  searchLabel: string
  searchDisabled: boolean
  onSearch: () => void
}

function SearchInputActions({
  showClear,
  clearLabel,
  onClear,
  showSearch,
  searchLabel,
  searchDisabled,
  onSearch,
}: SearchInputActionsProps) {
  return (
    <InputGroup.Addon
      align='inline-end'
      className={showSearch ? 'gap-1 pl-1' : undefined}
    >
      {showClear && (
        <InputGroup.Button
          variant='stealth'
          aria-label={clearLabel}
          onClick={onClear}
        >
          <XIcon />
        </InputGroup.Button>
      )}
      {showSearch && (
        <InputGroup.Button
          aria-label={searchLabel}
          title={searchLabel}
          disabled={searchDisabled}
          onClick={onSearch}
        >
          <SearchIcon />
        </InputGroup.Button>
      )}
    </InputGroup.Addon>
  )
}
