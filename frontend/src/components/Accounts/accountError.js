export function accountError(error) {
  return error.response?.data?.error || error.message || 'The account request failed.';
}
