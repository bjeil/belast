export function BelastLogo({ className = 'h-9 w-9' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      className={className}
      aria-hidden="true"
    >
      <rect width="512" height="512" rx="108" fill="#132436" />
      <circle cx="256" cy="256" r="184" fill="none" stroke="#DBC067" strokeWidth="22" />
      <path
        d="M 166 148 H 280 C 324 148 346 168 346 202 C 346 226 332 242 310 249 C 338 256 354 276 354 306 C 354 342 332 364 292 364 V 274 C 292 260 282 254 268 254 H 250 L 166 310 V 271 L 242 220 H 274 C 288 220 296 212 296 202 C 296 192 288 184 274 184 H 216 V 218 L 166 251 Z"
        fill="#DBC067"
      />
      <rect x="166" y="334" width="28" height="30" rx="4" fill="#FFFFFF" />
      <rect x="208" y="306" width="28" height="58" rx="4" fill="#FFFFFF" />
      <rect x="250" y="278" width="28" height="86" rx="4" fill="#FFFFFF" />
    </svg>
  );
}
