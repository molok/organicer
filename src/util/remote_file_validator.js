export const remoteValidatorRecord = (client, validator) => {
  const namespace = client.binaryCacheNamespace || client.type;
  return namespace && validator ? { namespace, value: validator } : null;
};

export const plainRemoteValidator = (remoteValidator) =>
  remoteValidator && typeof remoteValidator.toJS === 'function'
    ? remoteValidator.toJS()
    : remoteValidator;

export const remoteValidatorMatches = (storedValidator, client, remoteValidator) => {
  const stored = plainRemoteValidator(storedValidator);
  const namespace = client.binaryCacheNamespace || client.type;
  return !!(
    namespace &&
    remoteValidator &&
    remoteValidator.validator &&
    stored &&
    stored.namespace === namespace &&
    stored.value === remoteValidator.validator
  );
};
