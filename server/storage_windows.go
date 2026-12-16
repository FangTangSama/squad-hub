package main

import "golang.org/x/sys/windows"

func storageCapacity(path string) (total, free uint64, err error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return
	}
	err = windows.GetDiskFreeSpaceEx(p, &free, &total, nil)
	return
}
