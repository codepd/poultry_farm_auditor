output "role_arns" {
  value       = { for k, r in aws_iam_role.this : k => r.arn }
  description = "Map of IAM role ARNs created for EKS Pod Identity associations"
}

output "addon_arn" {
  value       = aws_eks_addon.pod_identity_agent.arn
  description = "ARN of the eks-pod-identity-agent EKS add-on"
}
