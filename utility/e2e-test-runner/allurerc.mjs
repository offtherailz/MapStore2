/**
 * Configuration of Allure Report, for the results of the `allure-playwright` reporter:
 *
 *   npx allure generate --config utility/e2e-test-runner/allurerc.mjs <results folders>
 *
 * A test that runs in several profiles (the smoke suite, the suites with tests for more
 * than one profile) gives one result per profile: each profile is an environment of the
 * report, named by the `profile` label of the results, so they are not shown as retries
 * of one test.
 */
export default {
    dynamicEnvironments: { label: 'profile' }
};
