/**
 * Types for the per-flag files of `country-flag-icons/string/3x2`.
 *
 * The package ships a type file for that folder's index only. When a
 * tree-shake list limits the flags, the generated `countryFlagSvgs` registry
 * in `components/ui/CountryFlag/` imports each flag from its own file, such
 * as `country-flag-icons/string/3x2/ES`, so the bundle carries nothing else.
 * Each of those files default-exports the flag's SVG markup.
 */
declare module 'country-flag-icons/string/3x2/*' {
    const svg: string;
    export default svg;
}
