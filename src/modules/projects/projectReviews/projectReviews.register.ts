import { defineRegister } from '../../../core/crud/register.js';
import { projectReviewsFields, projectReviewsMeta } from './projectReviews.fields.generated.js';

export const projectReviewsRegister = defineRegister({ ...projectReviewsMeta, fields: projectReviewsFields });
