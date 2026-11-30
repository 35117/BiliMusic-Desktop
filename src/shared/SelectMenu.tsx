import {Check, ChevronDown} from 'lucide-react'
import {ActionMenu} from './ActionMenu'
import '../styles/components/select-menu.css'

export type SelectMenuOption = {readonly value: string; readonly label: string; readonly disabled?: boolean}

export function SelectMenu({
  label,
  value,
  options,
  onChange,
  disabled,
  className = '',
  placeholder
}: {
  readonly label: string
  readonly value: string
  readonly options: readonly SelectMenuOption[]
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
  readonly className?: string
  readonly placeholder?: string
}) {
  const selected = options.find(option => option.value === value)
  return (
    <span className={`select-menu ${className}`.trim()}>
      <ActionMenu
        label={label}
        panelRole="listbox"
        disabled={disabled}
        triggerClassName="select-menu-trigger"
        matchTriggerWidth
        icon={
          <>
            <span className="select-menu-value">{selected?.label ?? placeholder ?? ''}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </>
        }
      >
        {close => (
          <>
            {options.map(option => (
              <button
                type="button"
                key={option.value}
                role="option"
                aria-selected={option.value === value}
                disabled={option.disabled}
                className="select-menu-option"
                onClick={() => {
                  close()
                  if (option.value !== value) onChange(option.value)
                }}
              >
                <span>{option.label}</span>
                {option.value === value && <Check size={15} aria-hidden="true" />}
              </button>
            ))}
          </>
        )}
      </ActionMenu>
    </span>
  )
}
