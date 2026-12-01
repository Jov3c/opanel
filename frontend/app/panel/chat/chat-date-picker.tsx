import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { $ } from "@/lib/i18n";

const monthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });
const weekdayLabel = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });

export function ChatDatePicker({
  today, selected, availableDates, onSelect
}: {
  today: string
  selected: string | null
  availableDates: string[]
  onSelect: (date: string | null) => void
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => new Date(`${selected ?? today}T00:00:00Z`));
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth();
  const start = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

  const select = (date: string | null) => {
    onSelect(date);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <CalendarDays />
          {selected ?? $("chat.date")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="icon-sm" aria-label={$("chat.previous-month")} onClick={() => setMonth(new Date(Date.UTC(year, monthIndex - 1, 1)))}>
            <ChevronLeft />
          </Button>
          <span className="text-sm font-medium" aria-live="polite">{monthLabel.format(month)}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={$("chat.next-month")}
            disabled={new Date(Date.UTC(year, monthIndex + 1, 1)).toISOString().slice(0, 10) > today}
            onClick={() => setMonth(new Date(Date.UTC(year, monthIndex + 1, 1)))}>
            <ChevronRight />
          </Button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground">
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i}>{weekdayLabel.format(new Date(Date.UTC(2024, 0, 7 + i)))}</span>
          ))}
          {Array.from({ length: start }, (_, i) => <span key={`blank-${i}`}/>)}
          {Array.from({ length: days }, (_, i) => {
            const day = new Date(Date.UTC(year, monthIndex, i + 1));
            const value = day.toISOString().slice(0, 10);
            return (
              <Button
                key={value}
                variant={selected === value ? "default" : "ghost"}
                size="sm"
                className="h-8 w-full p-0"
                aria-label={dayLabel.format(day)}
                aria-pressed={selected === value}
                aria-current={today === value ? "date" : undefined}
                disabled={value > today || !availableDates.includes(value)}
                onClick={() => select(value)}>
                {i + 1}
              </Button>
            );
          })}
        </div>
        <Button variant="outline" size="sm" className="w-full" onClick={() => select(null)}>{$("chat.live")}</Button>
      </PopoverContent>
    </Popover>
  );
}
