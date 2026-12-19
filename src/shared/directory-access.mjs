// Who may do what with a directory listing (a gym FitFlex lists for information only; commercialStatus 'none').
// One place, used by every route that can reach a listing, the older admin routes included.
//
//   directory          contributor: see listings, add drafts (Quick Add), edit drafts and their photos, check details, record
//                      what an owner said. Cannot publish, merge or archive, and cannot edit a listing that is not a draft.
//   directory_manage   supervisor: all of that on any listing, and publish, unpublish, merge, separate, archive, restore.
//   gyms               partner gyms, and any gym's commercial status (onboarding, active, suspended). Opens nothing else here.
// A super-admin (portalUser not true) has everything; every write is audited with the account that made it.
export const DIRECTORY = 'directory';
export const DIRECTORY_MANAGE = 'directory_manage';

const holds = (claims, scope) => claims?.userType === 'admin' && (!claims.portalUser || (Array.isArray(claims.aclPermissions) && claims.aclPermissions.includes(scope)));
export const mayManageListings = claims => holds(claims, DIRECTORY_MANAGE);
export const mayContributeListings = claims => holds(claims, DIRECTORY) || holds(claims, DIRECTORY_MANAGE);
export const mayManagePartners = claims => holds(claims, 'gyms');
export const needsScope = scope => ({ error: 'acl_forbidden', status: 403, requiredScope: scope });
