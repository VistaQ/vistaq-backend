# Account-wide infrastructure

Resources that every stage shares, created once per AWS account outside the stage stacks in `serverless.yml`.

## SES sending identity for Cognito email

The user pools live in ap-southeast-5 (Malaysia). For a pool in that region, Cognito sends through its own SES configuration (`DEVELOPER`) only with an identity in **ap-southeast-2 (Sydney)**, the first SES region its docs list for Malaysia. An identity in ap-southeast-5 is not accepted.

1. Create the `vistaq.co` domain identity with Easy DKIM:

   ```bash
   aws cloudformation deploy --region ap-southeast-2 \
     --stack-name vistaq-email --template-file infra/email-identity.yml
   ```

   The stack outputs `DkimRecord1` to `DkimRecord3`. Add each as a CNAME in the vistaq.co DNS on Vercel. The identity is verified once SES sees them.

2. Let Cognito in ap-southeast-5 send through it. CloudFormation has no resource for an SES sending authorization policy, so this step is a CLI call:

   ```bash
   aws sesv2 create-email-identity-policy --region ap-southeast-2 \
     --email-identity vistaq.co --policy-name cognito-ap-southeast-5 \
     --policy file://infra/ses-cognito-policy.json
   ```

   The policy trusts `cognito-idp.ap-southeast-5.amazonaws.com`, and only for this account's user pools in that region. To change it later, use `update-email-identity-policy` with the same name.

3. Check the identity and its policy:

   ```bash
   aws sesv2 get-email-identity --region ap-southeast-2 --email-identity vistaq.co \
     --query "{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status}"
   aws sesv2 get-email-identity-policies --region ap-southeast-2 --email-identity vistaq.co
   ```

4. Production access. SES starts every region in the sandbox, where it delivers only to verified addresses. Leaving the sandbox in ap-southeast-2 needs an AWS review, requested with `aws sesv2 put-account-details --production-access-enabled`. Until it is granted, keep every stage on Cognito's default email.

The stack keeps the identity if it is deleted (`DeletionPolicy: Retain`), because every stage's sign-in email depends on it.
