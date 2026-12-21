variable "cluster_name" {
  type        = string
  description = "EKS cluster name to install Pod Identity Agent and bind ServiceAccount roles"
}

variable "pod_identities" {
  type = map(object({
    namespace       = string
    service_account = string
    bucket_arn      = string
  }))
  description = "Map of EKS Pod Identity associations granting scoped S3 access to each ServiceAccount"
}

variable "tags" {
  type    = map(string)
  default = {}
}
