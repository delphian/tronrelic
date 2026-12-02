/**
 * @fileoverview Regions the sanctions list starts with on a new deployment.
 */

/**
 * The parts of Ukraine under a comprehensive US embargo, as full ISO 3166-2
 * codes: Luhansk (`UA-09`), Donetsk (`UA-14`), Sevastopol (`UA-40`), and
 * Crimea (`UA-43`), sorted as a saved list is. OFAC sanctions these regions rather than a whole
 * country, which is why the location check needs the region header as well
 * as the country.
 *
 * A geolocation database may place an address there under Russia rather than
 * Ukraine, in which case no region code on this list matches it. Check which
 * codes such visitors actually arrive with before relying on these alone.
 */
export const DEFAULT_SANCTIONED_REGIONS: readonly string[] = ['UA-09', 'UA-14', 'UA-40', 'UA-43'];
