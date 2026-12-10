import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui.jsx';

const searchText = (text) => text.toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();

export const peopleOptions = (people) => people.map((u) => ({
  value: u.id, label: u.name, keywords: [u.email, u.department].filter(Boolean).join(' '),
}));

export const planOptions = (plans) => plans.map((p) => ({
  value: p.id, label: `${p.year} · ${p.parent_id ? '↳ ' : ''}${p.title}`,
}));

export const departmentOptions = (departments) => departments.map((name) => ({ value: name, label: name }));

export default function SearchSelect({
  label, value, options, onChange, placeholder = 'Выберите…', emptyLabel,
  multiple = false, freeText = false, deferred = false, disabled = false, field = false, className = '',
}) {
  const id = useId();
  const control = useRef(null);
  const input = useRef(null);
  const panel = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(null);
  const [active, setActive] = useState(-1);
  const [draft, setDraft] = useState(null);
  const selected = multiple ? draft ?? value : [];
  const current = multiple ? '' : options.find((o) => o.value === value)?.label ?? (freeText ? value : emptyLabel ?? '');
  const menu = emptyLabel === undefined ? options : [{ value: '', label: emptyLabel }, ...options];
  const terms = searchText(open ? query ?? '' : '').split(/\s+/).filter(Boolean);
  const matches = menu.filter((o) => {
    const text = searchText(`${o.label} ${o.keywords ?? ''}`);
    return terms.every((term) => text.includes(term));
  });
  const activeOption = matches[active];
  const activeText = query ?? (freeText ? value : '');

  useLayoutEffect(() => {
    if (!open || !panel.current || !control.current) return undefined;
    const place = () => {
      const rect = control.current.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const flip = below < 200 && above > below;
      Object.assign(panel.current.style, {
        left: `${rect.left}px`,
        width: `${rect.width}px`,
        maxHeight: `${Math.max(0, Math.min(240, flip ? above : below))}px`,
        top: flip ? 'auto' : `${rect.bottom + 4}px`,
        bottom: flip ? `${window.innerHeight - rect.top + 4}px` : 'auto',
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(control.current);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    if (active >= 0) panel.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const show = () => {
    setQuery(null);
    setActive(-1);
    setOpen(true);
  };
  const finish = (cancelText = false) => {
    if (!open) return;
    if (multiple && draft) onChange(draft);
    if (freeText && deferred && !cancelText && activeText !== value) onChange(activeText);
    setDraft(null);
    setOpen(false);
  };
  const toggle = (id) => {
    const next = selected.includes(id) ? selected.filter((person) => person !== id) : [...selected, id];
    if (deferred && open) setDraft(next);
    else onChange(next);
  };
  const choose = (option) => {
    if (option.disabled) return;
    if (multiple) {
      toggle(option.value);
      setQuery('');
      setActive(-1);
    } else {
      onChange(option.value);
      setOpen(false);
    }
  };
  const keyDown = (e) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) show();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const start = active < 0 ? (step > 0 ? -1 : matches.length) : active;
      for (let i = start + step; i >= 0 && i < matches.length; i += step) {
        if (!matches[i].disabled) { setActive(i); break; }
      }
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (activeOption && !activeOption.disabled) choose(activeOption);
      else finish();
    }
  };

  return (
    <div className={`search-select ${field ? 'field' : ''} ${className}`} onClick={(e) => e.stopPropagation()}>
      {field && <label htmlFor={id} className="field-label">{label}</label>}
      <div className="search-select-control" ref={control}>
        {selected.map((id) => {
          const option = options.find((o) => o.value === id);
          const name = option?.label ?? `#${id}`;
          return <span key={id} className="search-select-chip">
            {name}
            {!disabled && !option?.disabled && (
              <button type="button" aria-label={`Удалить: ${name}`} onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggle(id)}><Icon n="x" size={12} /></button>
            )}
          </span>;
        })}
        <input
          ref={input} id={id} type="text" role="combobox" aria-label={field ? undefined : label} autoComplete="off"
          aria-expanded={open} aria-controls={open ? `${id}-options` : undefined}
          aria-activedescendant={open && activeOption ? `${id}-option-${active}` : undefined}
          aria-autocomplete="list" disabled={disabled}
          value={open ? activeText : current}
          placeholder={open && !freeText ? 'Поиск…' : selected.length ? '' : placeholder}
          onFocus={show} onClick={() => !open && show()} onBlur={() => finish()} onKeyDown={keyDown}
          onChange={(e) => {
            const text = e.target.value;
            setOpen(true);
            setQuery(text);
            setActive(-1);
            if (freeText && !deferred) onChange(text);
          }}
        />
        <button type="button" className="search-select-arrow" tabIndex={-1} disabled={disabled}
          aria-label={open ? 'Закрыть список' : 'Открыть список'} onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) finish();
            else { input.current.focus(); show(); }
          }}>⌄</button>
      </div>
      {open && createPortal(
        <div ref={panel} id={`${id}-options`} role="listbox" aria-label={label}
          aria-multiselectable={multiple || undefined} className="search-select-options">
          {matches.map((option, i) => {
            const isSelected = multiple ? selected.includes(option.value) : option.value === value;
            return <div key={option.value} role="option" id={`${id}-option-${i}`} aria-selected={isSelected}
              aria-disabled={option.disabled || undefined} className={i === active ? 'active' : undefined}
              onMouseDown={(e) => e.preventDefault()} onClick={() => choose(option)}>
              {multiple && <span className="search-select-check" aria-hidden="true">{isSelected && <Icon n="check" size={13} />}</span>}
              <span>{option.label}</span>
            </div>;
          })}
          {!matches.length && <div className="search-select-empty" role="status">{freeText && query ? 'Такого подразделения пока нет' : 'Ничего не найдено'}</div>}
        </div>, document.body,
      )}
    </div>
  );
}
