# VinuSafe

## Local development

Install the dependencies with `yarn install --frozen-lockfile`, then start the development server with `yarn dev`.
Open the local URL printed by Next.js.

The main page is in [src/app/page.js](src/app/page.js). It renders [Main](src/components/Main.js) inside the MetaMask and Recoil providers.

## Checks

Run `yarn test`, `yarn lint` and `yarn build`. To preview the production build locally, run `yarn start` after the build finishes.
