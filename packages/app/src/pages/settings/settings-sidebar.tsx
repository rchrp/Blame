import * as React from "react"
import { SearchIcon, XIcon } from "lucide-react"

import { DialogDescription, DialogTitle } from "@/components/ui/dialog"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { cn } from "@/lib/utils"
import {
  searchSettings,
  settingsNavGroups,
  settingsSection,
  type SettingsSection,
} from "./settings-catalog"
import type { SettingsItemId, SettingsSectionId } from "./settings-section"

/**
 * The sections by group, and a search over every setting's name: typing
 * replaces the sections with the settings found, Enter opens the first.
 */
export function SettingsSidebar({
  activeSection,
  onNavigate,
}: {
  activeSection: SettingsSectionId
  onNavigate(section: SettingsSectionId, item?: SettingsItemId): void
}) {
  const [query, setQuery] = React.useState("")
  const input = React.useRef<HTMLInputElement>(null)
  const results = React.useMemo(() => searchSettings(query), [query])
  const searching = query.trim().length > 0

  // ⌘F / Ctrl+F searches the settings, as in most apps.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const open = (section: SettingsSectionId, item?: SettingsItemId) => {
    setQuery("")
    onNavigate(section, item)
  }

  return (
    <aside className="flex min-w-0 shrink-0 flex-col border-b bg-muted/30 md:w-64 md:border-r md:border-b-0">
      <div className="px-4 pt-5 pb-3">
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription className="sr-only">
          Configure Blame.
        </DialogDescription>
        <InputGroup className="mt-3 bg-background">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            ref={input}
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && results[0])
                open(results[0].section, results[0].item)
              if (event.key === "Escape" && searching) {
                event.preventDefault()
                event.stopPropagation()
                setQuery("")
              }
            }}
          />
          {searching ? (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label="Clear the search"
                size="icon-xs"
                onClick={() => {
                  setQuery("")
                  input.current?.focus()
                }}
              >
                <XIcon />
              </InputGroupButton>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
      </div>
      <nav
        aria-label="Settings sections"
        className="flex min-h-0 flex-1 gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:overflow-x-visible md:overflow-y-auto"
      >
        {searching ? (
          <SearchResults results={results} onOpen={open} />
        ) : (
          settingsNavGroups.map((group, index) => (
            <div
              key={group.title ?? index}
              className="flex gap-1 md:flex-col md:pb-2"
            >
              {group.title ? (
                <div className="hidden px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground md:block">
                  {group.title}
                </div>
              ) : null}
              {group.sections.map((section) => (
                <SettingsNavItem
                  key={section.id}
                  active={section.id === activeSection}
                  section={section}
                  onClick={() => open(section.id)}
                />
              ))}
            </div>
          ))
        )}
      </nav>
    </aside>
  )
}

function SettingsNavItem({
  active,
  onClick,
  section,
}: {
  active: boolean
  onClick(): void
  section: SettingsSection
}) {
  const Icon = section.icon
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-w-38 items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground md:min-w-0",
        active && "bg-foreground/10 text-foreground"
      )}
      onClick={onClick}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{section.title}</span>
    </button>
  )
}

function SearchResults({
  onOpen,
  results,
}: {
  onOpen(section: SettingsSectionId, item?: SettingsItemId): void
  results: ReturnType<typeof searchSettings>
}) {
  if (!results.length)
    return (
      <p className="px-3 py-2 text-sm text-muted-foreground">
        No setting matches.
      </p>
    )
  return (
    <div className="flex gap-1 md:flex-col" role="list">
      {results.map((result, index) => {
        const section = settingsSection(result.section)
        const Icon = section.icon
        return (
          <button
            key={`${result.section}:${result.item ?? result.title}`}
            type="button"
            role="listitem"
            className={cn(
              "flex min-w-48 items-start gap-3 rounded-lg px-3 py-1.5 text-left text-sm hover:bg-foreground/5 md:min-w-0",
              index === 0 && "bg-foreground/5"
            )}
            onClick={() => onOpen(result.section, result.item)}
          >
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="block truncate font-medium">{result.title}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {section.title}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
