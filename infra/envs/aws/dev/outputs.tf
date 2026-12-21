output "vpc_id" {
  value = module.vpc.vpc_id
}

output "eks_cluster_name" {
  value = module.eks.cluster_name
}

output "db_endpoint" {
  value = module.rds.db_endpoint
}

output "frontend_bucket_name" {
  value = module.s3_cdn.bucket_name
}

output "documents_bucket_name" {
  value       = module.s3_documents.bucket_name
  description = "S3 bucket name for ledgers, feed price sheets, and parsed excels"
}

output "documents_bucket_arn" {
  value       = module.s3_documents.bucket_arn
  description = "S3 bucket ARN for ledgers, feed price sheets, and parsed excels"
}

output "frontend_cdn_domain" {
  value = module.s3_cdn.cloudfront_domain_name
}

output "frontend_cloudfront_distribution_id" {
  value       = module.s3_cdn.cloudfront_distribution_id
  description = "CloudFront distribution ID for cache invalidation"
}

output "bastion_instance_id" {
  value = module.bastion.instance_id
}

output "ecr_repository_url" {
  value = module.ecr.repository_url
}

output "github_actions_role_arn" {
  value = module.github_oidc.role_arn
}

output "api_certificate_arn" {
  value       = var.api_domain_name != "" ? aws_acm_certificate_validation.api[0].certificate_arn : ""
  description = "ACM certificate ARN for API domain (use in Ingress annotation)"
}

output "api_domain_name" {
  value       = var.api_domain_name
  description = "API domain name"
}

output "route53_zone_id" {
  value       = var.api_domain_name != "" && length(data.aws_route53_zone.api) > 0 ? data.aws_route53_zone.api[0].zone_id : ""
  description = "Route53 zone ID for API domain"
}

output "cloudwatch_log_group_name" {
  value       = module.cloudwatch_logs.log_group_name
  description = "CloudWatch Logs group containing EKS pod stdout JSON logs"
}

output "cloudwatch_log_retention_days" {
  value       = module.cloudwatch_logs.log_retention_days
  description = "Retention period in days for EKS application logs"
}

output "pod_identity_role_arns" {
  value       = module.pod_identity.role_arns
  description = "IAM role ARNs bound to go-api ServiceAccounts via EKS Pod Identity"
}
