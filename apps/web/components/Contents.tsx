'use client';

import { useEffect, useState } from 'react';

/** "On this page": marks the section being read. */
export function Contents({
  label,
  headings,
}: {
  label: string;
  headings: { id: string; text: string }[];
}) {
  const [here, setHere] = useState(headings[0]?.id);
  useEffect(() => {
    const read = () => {
      const { scrollHeight } = document.documentElement;
      // A short last section never reaches the top of the window.
      const atEnd = innerHeight + scrollY >= scrollHeight - 2;
      const passed = headings.filter(
        (h) =>
          (document.getElementById(h.id)?.getBoundingClientRect().top ?? Infinity) <
          innerHeight / 3,
      );
      setHere((atEnd ? headings.at(-1) : (passed.at(-1) ?? headings[0]))?.id);
    };
    read();
    addEventListener('scroll', read, { passive: true });
    return () => removeEventListener('scroll', read);
  }, [headings]);
  return (
    <nav aria-label={label}>
      <h2>{label}</h2>
      <ul>
        {headings.map((h) => (
          <li key={h.id}>
            <a href={`#${h.id}`} aria-current={here === h.id ? 'location' : undefined}>
              {h.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
