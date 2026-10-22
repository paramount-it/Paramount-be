import { defineRegister } from '../../../core/crud/register.js';
import { siteIssuesFields, siteIssuesMeta } from './siteIssues.fields.generated.js';

export const siteIssuesRegister = defineRegister({ ...siteIssuesMeta, fields: siteIssuesFields });
