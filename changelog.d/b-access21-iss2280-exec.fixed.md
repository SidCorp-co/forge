**A k8s exec runs in the container it names.** On a pod with several containers, an exec that names none is refused, listing them, instead of running in the pod's default container.
