/**
 * The CDS Space mobile app in the stores. One list, used by the site footer
 * and by cMeet's milestone prompt, so a store link changes in one place.
 * The App Store opens the store itself until the iOS listing is live; swap
 * in the listing URL then.
 */
export const APP_STORES = [
    {
        name: "Google Play",
        caption: "Get it on",
        href: "https://play.google.com/store/apps/details?id=pro.cdsspace.app&pcampaignid=web_share",
        icon: (
            <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 shrink-0 fill-current">
                <path d="M3.6 1.8c-.3.3-.5.8-.5 1.4v17.6c0 .6.2 1.1.5 1.4l.1.1 9.9-9.9v-.2L3.7 1.7l-.1.1Z" />
                <path d="m16.9 15.7-3.3-3.3v-.2l3.3-3.3.1.1 3.9 2.2c1.1.6 1.1 1.7 0 2.3l-3.9 2.2h-.1Z" />
                <path d="m17 15.6-3.4-3.4-10 10c.4.4 1 .4 1.7.1l11.7-6.7" />
                <path d="M17 8.8 5.3 2.1c-.7-.4-1.3-.3-1.7.1l10 10L17 8.8Z" />
            </svg>
        ),
    },
    {
        name: "App Store",
        caption: "Download on the",
        href: "https://apps.apple.com/",
        icon: (
            <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 shrink-0 fill-current">
                <path d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1ZM13.9 5c.7-.9 1.2-2 1.1-3.2-1 0-2.3.7-3 1.6-.7.8-1.3 2-1.1 3.1 1.1.1 2.3-.6 3-1.5Z" />
            </svg>
        ),
    },
];
