/**
 * Sentral konfigurasjon for Goldilocks-terskler (beredskap, restitusjon og ACWR).
 * Samlet på ett sted slik at tersklene enkelt kan justeres og enhetstestes.
 */
export const READINESS_CONFIG = {
  /** Rullerende vindu (antall dager) for søvn-, nærings- og smerteflagg. */
  rollingWindowDays: 7,

  /** Søvnkvalitet (1–10): 7-dagers snitt. */
  sleep: {
    greenMin: 7, // >= 7: grønn
    amberMin: 5 // 5–6,9: gul, < 5: rød
  },

  /** Søvnlengde (timer): 7-dagers snitt (tilpasset ungdomsutøver). */
  sleepHours: {
    greenMin: 8, // >= 8 t: grønn
    amberMin: 7 // 7–7,9 t: gul, < 7 t: rød
  },

  /** Næringskvalitet (1–10): 7-dagers snitt. */
  nutrition: {
    greenMin: 7, // >= 7: grønn
    amberMin: 5 // 5–6,9: gul, < 5: rød
  },

  /** Smerte (1–10): høyeste registrerte nivå siste 7 dager. */
  pain: {
    amberMin: 1, // 1–5: gul (følg med)
    level2Min: 4, // >= 4 (eller >= 2 dager med smerte): trigger Nivå 2 (tilpasset belastning)
    redMin: 6 // >= 6: rød (prioriter restitusjon)
  },

  /** ACWR-soner (ukentlig AU vs 4-ukers rullerende snitt). */
  acwr: {
    lowMax: 0.8, // < 0,8: lav belastning
    sweetMax: 1.3, // 0,8–1,3: grønn «sweet spot»
    redMin: 1.5, // > 1,3 til < 1,5: gul advarsel; >= 1,5: rød høy risiko
    minHistoryDays: 21 // minimum dager siden første økt før ACWR-varsler aktiveres
  },

  /** Fosters treningsmonotoni (snitt / standardavvik siste 7 dager). */
  monotony: {
    moderateMin: 1.5,
    highMin: 2.0
  }
} as const;
