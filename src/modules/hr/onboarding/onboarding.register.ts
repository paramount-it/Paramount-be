import { defineRegister } from '../../../core/crud/register.js';
import { onboardingFields, onboardingMeta } from './onboarding.fields.generated.js';

export const onboardingRegister = defineRegister({ ...onboardingMeta, fields: onboardingFields });
