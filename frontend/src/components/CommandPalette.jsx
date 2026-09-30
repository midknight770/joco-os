import React, { useEffect, useMemo, useRef, useState } from "react";

export default function CommandPalette({ items, onClose, onRun }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.keywords || "").toLowerCase().includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function handleQuery(value) {
    setQuery(value);
    setIndex(0);
  }

  function handleKeyDown(event) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = filtered[index];
      if (item) onRun(item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <div className="jo-veil" onMouseDown={onClose}>
      <div
        className="jo-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          className="jo-palette-input"
          placeholder="Jump to a view or run a command…"
          aria-label="Command palette search"
          value={query}
          onChange={(event) => handleQuery(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="jo-palette-list" role="listbox" aria-label="Commands">
          {filtered.length === 0 && <div className="jo-palette-empty">No matching commands</div>}
          {filtered.map((item, i) => {
            const Icon = item.Icon;
            return (
              <button
                key={item.id}
                type="button"
                className="jo-palette-item"
                data-active={i === index}
                role="option"
                aria-selected={i === index}
                onMouseEnter={() => setIndex(i)}
                onClick={() => onRun(item)}
              >
                <span className="jo-palette-item-icon">{Icon ? <Icon size={15} strokeWidth={1.75} /> : null}</span>
                <span className="jo-palette-item-label">{item.label}</span>
                {item.hint && <span className="jo-palette-hint">{item.hint}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
