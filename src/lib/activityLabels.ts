const ACTION_LABELS: Record<string, string> = {
  'website.created': 'Website workspace created',
  'website.updated': 'Website settings updated',
  'website.published': 'Website published live',
  'website.rolled_back': 'Website restored to an earlier version',
  'website.uptime_checked': 'Website online & SSL security checked',
  'website.collaborator_added': 'Team member invited to website',
  'website.collaborator_updated': 'Team member access updated',
  'website.collaborator_removed': 'Team member removed from website',
  'file.created': 'New website file added',
  'file.folder_created': 'New folder created',
  'file.saved': 'Website file edited',
  'file.replaced': 'Website file replaced',
  'file.renamed': 'Website file renamed',
  'file.deleted': 'Website file removed',
  'files.imported_zip': 'Website files imported from ZIP',
  'files.imported_url': 'Website files imported from URL',
  'repository.linked': 'GitHub repository connected',
  'repository.pulled': 'Latest website files synced from GitHub',
  'repository.committed': 'Website changes backed up to GitHub',
  'change_request.created': 'Change request submitted',
  'change_request.updated': 'Agency updated your change request',
  'invoice.created': 'New invoice issued',
  'invoice.paid': 'Invoice payment recorded',
  'invoice.emailed': 'Invoice sent by email',
  'invoice.voided': 'Invoice voided',
  'client.created': 'Client account created',
  'client.updated': 'Client account details updated',
  'invitation.accepted': 'Account invitation accepted',
};

export function formatActivityLabel(action: string, details?: Record<string, unknown> | null): string {
  const base = ACTION_LABELS[action];
  if (base) {
    if (action === 'file.saved' || action === 'file.replaced' || action === 'file.created') {
      const filePath = typeof details?.path === 'string' ? details.path : null;
      return filePath ? `${base}: ${filePath}` : base;
    }
    if (action === 'change_request.created' || action === 'change_request.updated') {
      const title = typeof details?.title === 'string' ? details.title : null;
      return title ? `${base}: "${title}"` : base;
    }
    if (action === 'invoice.created' || action === 'invoice.paid') {
      const num = typeof details?.invoiceNumber === 'string' ? details.invoiceNumber : null;
      return num ? `${base} (${num})` : base;
    }
    return base;
  }

  const cleaned = action.replace(/[._]/g, ' ').trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : 'Activity recorded';
}
