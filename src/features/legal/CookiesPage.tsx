import { LegalLayout, Section, Table } from "./LegalLayout";

export default function CookiesPage() {
  return (
    <LegalLayout
      title="Cookies and browser storage"
      intro={
        <p>
          Convolve sets no cookies and uses no analytics, advertising or tracking technologies. The website only keeps
          what it needs to work in your browser&apos;s local and session storage, so there is no consent banner.
        </p>
      }
    >
      <Section id="storage" title="What is stored in your browser">
        <Table
          head={["Name", "Type", "Purpose", "Duration"]}
          rows={[
            ["convolve-auth", "Local storage", "Keeps you signed in (session and refresh token)", "Until you sign out or the session ends"],
            ["convolve-auth-code-verifier", "Local storage", "One-time code that completes sign-in with Google", "Removed when sign-in completes"],
            ["convolve.account.<user>.runs", "Local storage", "This account's active and recent research runs on this browser. The server list is authoritative", "Until you clear this browser's storage"],
            ["convolve.account.<user>.paper-wallet", "Local storage", "This account's simulated paper-wallet figure on this browser. It is not a broker balance or the bot ledger", "Until you clear this browser's storage"],
            ["convolve.account.<user>.profile-name and profile-email", "Local storage", "Optional display name and email cached in this browser. The account profile on the server is authoritative", "Until you clear this browser's storage"],
            ["convolve.handoff.referral", "Local storage", "An invite code waiting for the account that signs up with it. Another account cannot claim a code already bound", "Removed once used, or after 14 days"],
            ["convolve.handoff.terms", "Session storage", "Carries acceptance of the Terms through Google sign-up until it is recorded for the new account", "Until recorded, the tab closes, or 30 minutes"],
            ["convolve.account.<user>.dismissed-runs", "Session storage", "Run notifications this account has dismissed in this tab", "Until the tab is closed or you sign out"],
            ["convolve.account.<user>.tour-spot", "Session storage", "Which control this account's guided tour is pointing at", "Until the tab is closed or you sign out"],
          ]}
        />
        <p>
          These items are strictly necessary to provide the workspace you requested. They are not shared with third
          parties and are not used to track you across websites. Your tour progress and Terms acceptance are also stored
          with your account on our servers, as described in the <a href="/privacy">Privacy Policy</a>.
        </p>
      </Section>

      <Section id="third" title="Third parties">
        <p>
          The website loads typefaces from Google Fonts; your browser therefore sends your IP address to Google. Google
          Fonts does not set cookies. If you choose to sign in with Google, Google sets its own cookies on its sign-in
          pages under Google&apos;s privacy policy.
        </p>
        <p>
          When you buy a subscription or credits, or manage your billing, you are taken to our payment provider&apos;s
          checkout or billing pages. The provider sets its own cookies there, for example to prevent fraud and remember
          the payment session, under its own policy. Convolve&apos;s own pages still set no cookies.
        </p>
      </Section>

      <Section id="control" title="Your choices">
        <p>
          You can delete local storage at any time in your browser settings. Signing out removes the session. If you
          clear storage you will be signed out and the workspace will forget local preferences; your research stored on
          our servers is not affected.
        </p>
        <p>
          If we ever introduce optional analytics or similar technologies, we will ask for your consent first and let you
          change that choice at any time.
        </p>
      </Section>
    </LegalLayout>
  );
}
