/**
 * CORS for a Web app on another origin (self-hosted split deployments). B-994: PATCH is listed
 * because the Web renames artifacts (`PATCH /v2/artifacts/:id`) and edits share links with it;
 * without it the preflight fails cross-origin.
 */
export const CORS_OPTIONS = {
    origin: '*',
    allowedHeaders: '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
};
