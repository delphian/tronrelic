/**
 * @fileoverview The visitor a per-visitor widget's data fetcher renders for.
 *
 * Widget data is normally cached per route and shared by every visitor, so
 * an ordinary fetcher never learns who asked. A widget type registered with
 * `perVisitor: true` runs outside that cache on every request and receives
 * this object, which carries the request headers the frontend forwards on
 * the visitor's behalf: the Cloudflare location headers (`cf-ipcountry`,
 * `x-client-region`, `cf-ray`), the user agent, and the address chain.
 *
 * The shape matches `Pick<IHttpRequest, 'headers'>`, so it can be passed
 * straight to a service that decides from a request, such as
 * `ISanctionsService.resolveRequest(visitor)`.
 *
 * @module types/widget-types/IWidgetVisitor
 */

/**
 * Request context for one visitor, given only to per-visitor widget fetchers.
 */
export interface IWidgetVisitor {
    /**
     * Headers of the request the widgets are resolved for, with lower-case
     * names. On a server render these are the visitor headers the frontend
     * forwards; on the browser's own refetch they are the browser's headers.
     * No cookies are included, so a fetcher cannot tell who is signed in.
     */
    readonly headers: Record<string, string | string[] | undefined>;
    /**
     * The visitor's address as the backend resolved it from the forwarded
     * chain. Absent when the request carried none.
     */
    readonly ip?: string;
}
