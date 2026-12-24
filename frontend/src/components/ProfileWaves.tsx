/**
 * The swell behind a record's identity.
 *
 * Operators and Customers open on a soft field of the brand blue with a drawn
 * swell across it, and that — not the type or the spacing — is what makes those
 * two feel like the front of a record rather than the top of a table. It is the
 * one part of the CRM header that had not travelled to the other modules.
 *
 * Drawn rather than shipped as an image: eighteen stroked paths cost nothing,
 * take the page's own `--primary` so they follow whatever the page sets, and
 * stay crisp at any width. It carries no meaning, so it is `aria-hidden` and
 * sits behind everything on its own z-index.
 *
 * Lives in its own file because two different headers draw it now — the shared
 * `RecordProfileHeader` and Patrol's bespoke hero — and one set of paths in one
 * place is the only way they stay the same wave.
 *
 * Its parent must carry `data-profile` (for `isolation: isolate`, without which
 * a negative z-index slides behind the page and vanishes) and must live inside
 * `.record-detail`, which is where the geometry and colour are defined.
 */
export function ProfileWaves() {
  return (
    <svg data-profile-waves="" viewBox="0 0 600 190" fill="none" aria-hidden="true">
      {Array.from({ length: 18 }, (_, i) => (
        <path
          key={i}
          d={`M0 ${105 + i * 3} C100 ${-25 + i * 4}, 155 ${195 - i}, 280 ${95 + i * 2} S430 ${-35 + i * 4}, 600 ${30 + i * 4}`}
        />
      ))}
    </svg>
  );
}

export default ProfileWaves;
