/**
 * @fileoverview How the MCP server describes itself, in the opening handshake,
 * in its Server Card, and in the site's ARD manifest.
 *
 * Clients show these values in their connector lists, and registries index the
 * card and the manifest. Every place must say the same thing, so one value
 * built at startup feeds all of them.
 */

/** One icon a client may show beside the server. */
export interface IMcpServerIcon {
    /** Absolute HTTPS URL of the image. */
    src: string;

    /** The image's media type, such as `image/png`. */
    mimeType: string;

    /** Pixel sizes the image provides, as `WxH` strings. */
    sizes: string[];
}

/** The server's name, description, site, and icon. */
export interface IMcpServerIdentity {
    /**
     * Reverse-DNS name of the site plus `/mcp`, such as `com.tronrelic/mcp`.
     * The Server Card requires this form, and the official MCP Registry uses
     * the same namespace rule.
     */
    name: string;

    /** Display name. */
    title: string;

    /** Version reported to clients; bump when the served surface changes shape. */
    version: string;

    /** One sentence, at most 100 characters, saying what the public server offers. */
    description: string;

    /**
     * Two to five questions a person might ask that the server's anonymous
     * tools answer. Registries reading the ARD manifest build their search
     * index from these, so an entry without them is listed but never found.
     * They describe the same tools as {@link description} and change with it.
     */
    representativeQueries: readonly string[];

    /**
     * Where a person reads about the server and how to connect to it: the
     * `/p/mcp` docs page. Reported as `websiteUrl` in the handshake and the
     * Server Card, which clients and registries show as the server's link.
     */
    websiteUrl: string;

    /**
     * The site's origin, such as `https://tronrelic.com`. Used where the site
     * itself is meant rather than the docs page: naming the site in the
     * instructions and naming the publisher in the ARD manifest.
     */
    siteUrl: string;

    /** Icons for client connector lists. */
    icons: IMcpServerIcon[];

    /** The site's terms of use. */
    termsUrl: string;

    /** The site's privacy policy. */
    privacyUrl: string;
}
