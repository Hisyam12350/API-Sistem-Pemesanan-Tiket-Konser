const validate = (schema, source = 'body') => (req, res, next) => {
  const result = schema.safeParse(req[source]);
  if (!result.success) {
    const flattened = result.error.flatten();
    const fieldErrors = flattened.fieldErrors;
    const formErrors = flattened.formErrors;
    const hasFieldErrors = Object.keys(fieldErrors).length > 0;
    const message =
      !hasFieldErrors && formErrors.length > 0 ? formErrors[0] : 'Validasi gagal';
    return res.status(400).json({
      success: false,
      message,
      errors: fieldErrors,
      ...(formErrors.length > 0 ? { formErrors } : {})
    });
  }
  // Digabung (bukan ditimpa) supaya beberapa validate() berurutan (params + query + body) saling melengkapi.
  req.validated = { ...(req.validated || {}), ...result.data };
  next();
};

module.exports = { validate };