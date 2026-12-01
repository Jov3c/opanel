import { useRef } from "react";
import { CaseSensitive, Regex, TextSearch } from "lucide-react";
import { useKeydown } from "@/hooks/use-keydown";
import { googleSansCode } from "@/lib/fonts";
import { cn } from "@/lib/utils";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "./ui/input-group";

export function parseSearchRegex(query: string) {
  try {
    return new RegExp(query);
  } catch {
    return new RegExp("");
  }
}

export function matchesSearch(text: string, filter: string | RegExp, caseSensitive: boolean) {
  if(filter instanceof RegExp) return filter.test(text);
  return caseSensitive ? text.includes(filter) : text.toLowerCase().includes(filter.toLowerCase());
}

export function MessageSearch({
  placeholder, maxLength, searchString, setSearchString, searchCaseSensitive, setSearchCaseSensitive, searchRegexMode, setSearchRegexMode
}: {
  placeholder: string
  maxLength?: number
  searchString: string
  setSearchString: (value: string) => void
  searchCaseSensitive: boolean
  setSearchCaseSensitive: (value: boolean) => void
  searchRegexMode?: boolean
  setSearchRegexMode?: (value: boolean) => void
}) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  useKeydown("a", { ctrl: true }, () => searchInputRef.current?.select());
  return (
    <InputGroup className="h-6 rounded-sm">
      <InputGroupAddon className="pl-2">
        <TextSearch />
      </InputGroupAddon>
      <InputGroupInput
        autoFocus
        aria-label={placeholder}
        placeholder={placeholder}
        maxLength={maxLength}
        value={searchString}
        onChange={(e) => setSearchString(e.target.value)}
        className={cn("px-2 text-xs!", googleSansCode.className)}
        ref={searchInputRef}/>
      <InputGroupAddon align="inline-end" className="pr-2 gap-0 *:px-1.5!">
        <InputGroupButton
          onClick={() => {
            setSearchCaseSensitive(!searchCaseSensitive);
            searchInputRef.current?.focus();
          }}
          className={cn("cursor-pointer transition-none hover:text-muted-foreground hover:bg-transparent!", searchCaseSensitive && "text-theme hover:text-theme")}>
          <CaseSensitive className="size-4"/>
        </InputGroupButton>
        {setSearchRegexMode && (
          <InputGroupButton
            onClick={() => {
              setSearchRegexMode(!searchRegexMode);
              searchInputRef.current?.focus();
            }}
            className={cn("cursor-pointer transition-none hover:text-muted-foreground hover:bg-transparent!", searchRegexMode && "text-theme hover:text-theme")}>
            <Regex />
          </InputGroupButton>
        )}
      </InputGroupAddon>
    </InputGroup>
  );
}
